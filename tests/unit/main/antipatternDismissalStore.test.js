// XLAP-022 (epic 41 §3.7 / §7, FR-211): dismiss and restore anti-pattern
// findings by fingerprint, and list the dismissed ones. Only user_finding_dismissal
// is written; every anti-pattern query hides a dismissal at once, without a
// re-run; nothing is written to the analysed repository.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dismissFinding,
  restoreFinding,
  listDismissedFindings,
  DISMISSAL_REASONS,
} from '../../../src/main/queries/antipatternDismissals.js';
import {
  getAntipatternFindings,
  getAntipatternStats,
  getAntipatternGroups,
} from '../../../src/main/queries/antipatternQueries.js';
import { openInsightDb } from '../../../src/shared/db/insightDb.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from './queries/seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SELF = 'logic/self-assign-or-compare';
const DUP = 'logic/duplicate-condition';

const insertFinding = (db, f) =>
  db
    .prepare(
      `INSERT INTO metric_antipattern_finding (commit_sha, path, start_line, end_line, rule_id, theme, category, language,
         severity, maturity, confidence, evidence, entry_points_reached, reach, symbol_id, fingerprint, suppressed, suppression)
       VALUES (@commitSha, @path, @line, @line, @rule, 'logic', 'correctness', 'javascript', @severity, 'default', 'high',
         '[{"kind":"Assign","name":"x"}]', 0, 'none', NULL, @fp, 0, NULL)`,
    )
    .run({ severity: 'warning', ...f });

/** B (older) then A (head). fp-moved lives at src/old.js in B and src/new.js in A. */
function seed(db) {
  seedCommit(db, {
    commitSha: COMMIT_B,
    committedAt: 1_600_000_000,
    analysedAt: 1_600_000_100,
    files: [{ path: 'src/a.js', content: 'x\n' }, { path: 'src/old.js', content: 'x\n' }],
  });
  seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', content: 'y\n' }, { path: 'src/new.js', content: 'x\n' }] });
  insertFinding(db, { commitSha: COMMIT_B, path: 'src/old.js', line: 2, rule: DUP, fp: 'fp-moved' });
  insertFinding(db, { commitSha: COMMIT_A, path: 'src/a.js', line: 3, rule: SELF, fp: 'fp-keep' });
  insertFinding(db, { commitSha: COMMIT_A, path: 'src/a.js', line: 7, rule: SELF, fp: 'fp-hide', severity: 'error' });
  insertFinding(db, { commitSha: COMMIT_A, path: 'src/new.js', line: 5, rule: DUP, fp: 'fp-moved' });
}

/** Every table's rows, as text, keyed by table name. */
function dumpTables(db) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .pluck()
    .all();
  return Object.fromEntries(tables.map((t) => [t, JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())]));
}

const shownFingerprints = (db) => ({
  list: getAntipatternFindings(db, COMMIT_A).findings.map((f) => f.fingerprint).sort(),
  groups: getAntipatternGroups(db, COMMIT_A)
    .themes.flatMap((t) => t.rules.flatMap((r) => r.files.flatMap((file) => file.findings.map((f) => f.fingerprint))))
    .sort(),
  stats: getAntipatternStats(db, COMMIT_A),
});

describe('anti-pattern dismissals: dismiss, restore and list (XLAP-022)', () => {
  let t;

  beforeEach(() => {
    t = makeTempDb();
    seed(t.db);
  });

  afterEach(() => t.cleanup());

  it('dismiss writes only user_finding_dismissal, with the rule, path and commit of the finding', () => {
    const before = dumpTables(t.db);
    const rec = dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-hide', reason: 'not_a_problem', now: 1_700_000_500 });
    expect(rec).toEqual({
      fingerprint: 'fp-hide',
      ruleId: SELF,
      reason: 'not_a_problem',
      pathAtDismissal: 'src/a.js',
      dismissedAt: 1_700_000_500,
      commitShaAtDismissal: COMMIT_A,
    });
    const after = dumpTables(t.db);
    const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
    expect(changed).toEqual(['user_finding_dismissal']);
  });

  it('dismissing again updates the reason; an unknown fingerprint or reason writes nothing', () => {
    dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-hide', reason: 'not_a_problem', now: 1 });
    const again = dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-hide', reason: 'intended', now: 2 });
    expect(again.reason).toBe('intended');
    expect(listDismissedFindings(t.db, COMMIT_A)).toHaveLength(1);

    const before = dumpTables(t.db);
    expect(dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-nope', reason: 'intended' })).toBeNull();
    expect(() => dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-keep', reason: 'meh' })).toThrow(TypeError);
    expect(() => dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: '', reason: 'intended' })).toThrow(TypeError);
    expect(dumpTables(t.db)).toEqual(before);
    expect(DISMISSAL_REASONS).toEqual(['not_a_problem', 'intended']);
  });

  it('restore deletes only the dismissal row', () => {
    dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-hide', reason: 'intended' });
    const before = dumpTables(t.db);
    expect(restoreFinding(t.db, 'fp-hide')).toEqual({ fingerprint: 'fp-hide', restored: true });
    const after = dumpTables(t.db);
    expect(Object.keys(after).filter((k) => after[k] !== before[k])).toEqual(['user_finding_dismissal']);
    expect(listDismissedFindings(t.db, COMMIT_A)).toEqual([]);
    expect(restoreFinding(t.db, 'fp-hide')).toEqual({ fingerprint: 'fp-hide', restored: false });
    expect(() => restoreFinding(t.db, 42)).toThrow(TypeError);
  });

  it('lists dismissed findings with their rule and last known path, newest first', () => {
    // Dismissed while it was at src/old.js (commit B); it has since moved to src/new.js.
    dismissFinding(t.db, { commitSha: COMMIT_B, fingerprint: 'fp-moved', reason: 'intended', now: 100 });
    dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-hide', reason: 'not_a_problem', now: 200 });
    const list = listDismissedFindings(t.db, COMMIT_A);
    expect(list.map((d) => [d.fingerprint, d.ruleId, d.path, d.pathAtDismissal, d.inCommit])).toEqual([
      ['fp-hide', SELF, 'src/a.js', 'src/a.js', true],
      ['fp-moved', DUP, 'src/new.js', 'src/old.js', true],
    ]);
    expect(list[1]).toMatchObject({ reason: 'intended', dismissedAt: 100, commitShaAtDismissal: COMMIT_B });
    expect(list[0].message).toEqual(expect.any(String));

    // A finding no snapshot has any more keeps the path it had when dismissed.
    t.db.prepare("DELETE FROM metric_antipattern_finding WHERE fingerprint = 'fp-moved'").run();
    const gone = listDismissedFindings(t.db, COMMIT_A).find((d) => d.fingerprint === 'fp-moved');
    expect(gone).toMatchObject({ path: 'src/old.js', inCommit: false });
  });

  it('a dismissed finding disappears from every anti-pattern query at once, without a re-run, and comes back on restore', () => {
    const metricBefore = JSON.stringify(t.db.prepare('SELECT * FROM metric_antipattern_finding ORDER BY id').all());
    const before = shownFingerprints(t.db);
    expect(before.list).toEqual(['fp-hide', 'fp-keep', 'fp-moved']);
    expect(before.groups).toEqual(before.list);
    expect(before.stats).toMatchObject({ total: 3, dismissed: 0, bySeverity: { error: 1, warning: 2 } });

    dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-hide', reason: 'not_a_problem' });
    const hidden = shownFingerprints(t.db);
    expect(hidden.list).toEqual(['fp-keep', 'fp-moved']);
    expect(hidden.groups).toEqual(['fp-keep', 'fp-moved']);
    expect(hidden.stats).toMatchObject({ total: 2, dismissed: 1, bySeverity: { error: 0, warning: 2 } });
    // No re-run: the findings themselves are untouched.
    expect(JSON.stringify(t.db.prepare('SELECT * FROM metric_antipattern_finding ORDER BY id').all())).toBe(metricBefore);

    restoreFinding(t.db, 'fp-hide');
    const back = shownFingerprints(t.db);
    expect(back.list).toEqual(before.list);
    expect(back.stats).toMatchObject({ total: 3, dismissed: 0 });
  });

  it('a dismissal made on a writable connection is seen by an open readonly one (the session) at once', () => {
    const reader = openInsightDb(t.repoPath, { userDataPath: t.userDataPath, readonly: true });
    try {
      expect(getAntipatternFindings(reader, COMMIT_A).total).toBe(3);
      dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-keep', reason: 'intended' });
      expect(getAntipatternFindings(reader, COMMIT_A).findings.map((f) => f.fingerprint)).not.toContain('fp-keep');
      expect(listDismissedFindings(reader, COMMIT_A).map((d) => d.fingerprint)).toEqual(['fp-keep']);
    } finally {
      reader.close();
    }
  });

  it('writes nothing under the analysed repository root', () => {
    fs.mkdirSync(path.join(t.repoPath, 'src'), { recursive: true });
    fs.writeFileSync(path.join(t.repoPath, 'src', 'a.js'), 'x\n');
    const snapshot = () => {
      const out = [];
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) walk(full);
          else {
            const s = fs.statSync(full);
            out.push([path.relative(t.repoPath, full), s.size, s.mtimeMs, fs.readFileSync(full, 'utf8')]);
          }
        }
      };
      walk(t.repoPath);
      return out.sort();
    };
    const before = snapshot();
    // As main does it: a short-lived writable connection opened by repo path.
    const w = openInsightDb(t.repoPath, { userDataPath: t.userDataPath });
    try {
      dismissFinding(w, { commitSha: COMMIT_A, fingerprint: 'fp-hide', reason: 'intended' });
      dismissFinding(w, { commitSha: COMMIT_A, fingerprint: 'fp-keep', reason: 'not_a_problem' });
      restoreFinding(w, 'fp-keep');
      listDismissedFindings(w, COMMIT_A);
    } finally {
      w.close();
    }
    expect(snapshot()).toEqual(before);
    expect(listDismissedFindings(t.db, COMMIT_A).map((d) => d.fingerprint)).toEqual(['fp-hide']);
  });
});

describe('anti-pattern dismissal IPC (XLAP-022)', () => {
  it('defines the dismiss, restore and list channels, documented in the header', async () => {
    const { IPC } = await import('../../../src/shared/ipcChannels.js');
    expect(IPC.ANTIPATTERN_DISMISS).toBe('antipatterns:dismiss');
    expect(IPC.ANTIPATTERN_RESTORE).toBe('antipatterns:restore');
    expect(IPC.ANTIPATTERN_DISMISSALS).toBe('antipatterns:dismissals');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['ANTIPATTERN_DISMISS', 'ANTIPATTERN_RESTORE', 'ANTIPATTERN_DISMISSALS']) {
      expect(header).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
    }
  });

  it('registers main handlers and exposes them on the preload bridge', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    for (const key of ['ANTIPATTERN_DISMISS', 'ANTIPATTERN_RESTORE', 'ANTIPATTERN_DISMISSALS']) {
      expect(main).toContain(`ipcMain.handle(IPC.${key},`);
    }
    const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.cjs'), 'utf8');
    expect(preload).toContain("ANTIPATTERN_DISMISS: 'antipatterns:dismiss'");
    expect(preload).toContain("ANTIPATTERN_RESTORE: 'antipatterns:restore'");
    expect(preload).toContain("ANTIPATTERN_DISMISSALS: 'antipatterns:dismissals'");
    expect(preload).toMatch(/dismiss: \(fingerprint, reason\) => ipcRenderer\.invoke\(IPC\.ANTIPATTERN_DISMISS, \{ fingerprint, reason \}\)/);
    expect(preload).toMatch(/restore: \(fingerprint\) => ipcRenderer\.invoke\(IPC\.ANTIPATTERN_RESTORE, fingerprint\)/);
    expect(preload).toMatch(/dismissals: \(\) => ipcRenderer\.invoke\(IPC\.ANTIPATTERN_DISMISSALS\)/);
  });
});
