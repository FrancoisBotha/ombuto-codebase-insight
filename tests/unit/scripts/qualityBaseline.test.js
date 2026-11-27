// scripts/quality-baseline.mjs (TSAFE-001, epic 40 §4.1): the quality parts
// of a stored insight.db and the inputs behind them (source files, smell
// findings by rule and severity, distinct file-rule pairs, tested / untested
// files) for the latest analysed commit, opened read-only with better-sqlite3.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { qualityBaseline, formatQualityBaseline } from '../../../scripts/quality-baseline.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/quality-baseline.mjs');
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

/** [path, is_test, has_test, loc, todo_count] per metric_file row of the latest commit. */
const FILES = [
  ['src/a.rs', 0, 1, 100, 2],
  ['src/b.rs', 0, 0, 50, 0],
  ['src/c.rs', 0, 1, 30, 1],
  ['src/d.rs', 0, 0, 20, 0],
  ['tests/cli.rs', 1, null, 40, 0],
  ['README.md', 0, null, 10, null],
];

/** [path, rule_id, severity, occurrences] per smell group of the latest commit. */
const SMELLS = [
  ['src/a.rs', 'rust/unwrap', 'warning', 40],
  ['src/a.rs', 'rust/unsafe', 'warning', 2],
  ['src/b.rs', 'rust/unwrap', 'warning', 1],
  ['src/b.rs', 'ts/any', 'error', 1],
  ['src/b.rs', 'ts/any', 'info', 1],
  ['tests/cli.rs', 'rust/unwrap', 'warning', 3],
];

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

describe('quality-baseline', () => {
  let repoDir;
  let userDataPath;
  let dbFile;

  beforeAll(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-qbaseline-repo-'));
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-qbaseline-ud-'));
    const db = openInsightDb(repoDir, { userDataPath });
    const snap = db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)');
    snap.run(OLD, 'main', 1, 1);
    snap.run(NEW, 'main', 2, 2);
    const run = db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, ?, ?, ?)');
    run.run(OLD, 1, 2, 'done');
    run.run(NEW, 3, 4, 'done');
    const file = db.prepare(
      `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max,
                                is_test, has_test, todo_count)
       VALUES (?, ?, ?, 'rust', ?, 0, 0, 0, ?, ?, ?)`,
    );
    for (const [p, isTest, hasTest, loc, todos] of FILES) file.run(NEW, p, path.posix.dirname(p), loc, isTest, hasTest, todos);
    file.run(OLD, 'src/old.rs', 'src', 10, 0, 0, 0);
    const smell = db.prepare("INSERT INTO metric_smell (commit_sha, path, line, language, rule_id, severity, message) VALUES (?, ?, ?, 'rust', ?, ?, 'm')");
    for (const [p, rule, severity, n] of SMELLS) for (let i = 0; i < n; i++) smell.run(NEW, p, i + 1, rule, severity);
    smell.run(OLD, 'src/old.rs', 1, 'rust/unwrap', 'warning');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    dbFile = insightDbPath(repoId(repoDir), { userDataPath });
  });
  afterAll(() => {
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  const withDb = async (fn) => {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(dbFile, { readonly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };

  it('reports source, test, tested and untested files of the latest commit', () =>
    withDb((db) => {
      const r = qualityBaseline(db);
      expect(r.commitSha).toBe(NEW);
      expect(r.files).toEqual({ sourceFiles: 4, testFiles: 1, testedFiles: 2, untestedFiles: 2, sourceLoc: 200 });
    }));

  it('reports smell findings by rule and severity, and distinct file-rule pairs at their highest severity', () =>
    withDb((db) => {
      const { smells } = qualityBaseline(db);
      expect(smells.total).toBe(48);
      expect(smells.bySeverity).toEqual({ error: 1, warning: 46, info: 1 });
      expect(smells.byRule).toEqual([
        { ruleId: 'rust/unwrap', severity: 'warning', count: 44, files: 3 },
        { ruleId: 'rust/unsafe', severity: 'warning', count: 2, files: 1 },
        { ruleId: 'ts/any', severity: 'error', count: 1, files: 1 },
        { ruleId: 'ts/any', severity: 'info', count: 1, files: 1 },
      ]);
      // (src/a.rs, unwrap), (src/a.rs, unsafe), (src/b.rs, unwrap), (src/b.rs, ts/any → error), (tests/cli.rs, unwrap)
      expect(smells.fileRulePairs).toEqual({ total: 5, bySeverity: { error: 1, warning: 4, info: 0 } });
      expect(smells.inTestPaths).toEqual({ total: 3, fileRulePairs: 1 });
    }));

  it('reports each quality part, its weight and the quality score the pipeline computes', () =>
    withDb((db) => {
      const { quality } = qualityBaseline(db);
      // TSAFE-005 counts each (file, rule) pair once at its highest severity:
      // 1 error × 3 + 4 warning × 1 = 7 points over 4 source files = 1.75 per
      // file against a limit of 2: 100 × (1 − 1.75 / 2) = 12.5. (Counting every
      // occurrence, 49.25 points, gave 0 before TSAFE-005.)
      expect(quality.parts).toEqual({ duplication: null, dead_code: 100, smells: 12.5, docs_todo: 75, tests: 50 });
      expect(Object.keys(quality.partWeights).sort()).toEqual(['dead_code', 'docs_todo', 'smells', 'tests']);
      expect(quality.inputs).toMatchObject({ deadCode: 0, todos: 3 });
      // Renormalised without duplication: (100×0.15 + 12.5×0.15 + 75×0.15 + 50×0.3) / 0.75.
      expect(quality.score).toBe(57.5);
    }));

  it('reports a named commit when asked', () =>
    withDb((db) => {
      const r = qualityBaseline(db, { commitSha: OLD });
      expect(r.files.sourceFiles).toBe(1);
      expect(r.smells.total).toBe(1);
      expect(formatQualityBaseline(r)).toContain(OLD);
    }));

  it('prints the parts, inputs and score from the command line without changing the database', () => {
    const before = sha256(dbFile);
    const out = execFileSync(process.execPath, [SCRIPT, dbFile], { encoding: 'utf8' });
    expect(out).toContain(NEW);
    expect(out).toMatch(/Source files:\s+4/);
    expect(out).toMatch(/Untested files:\s+2/);
    expect(out).toMatch(/rust\/unwrap\s+warning\s+44/);
    expect(out).toMatch(/File-rule pairs:\s+5/);
    expect(out).toMatch(/smells\s+12\.50/);
    expect(out).toMatch(/tests\s+50/);
    expect(out).toMatch(/Quality score:\s+57\.50/);
    expect(sha256(dbFile)).toBe(before);
    const json = JSON.parse(execFileSync(process.execPath, [SCRIPT, dbFile, '--json'], { encoding: 'utf8' }));
    expect(json.quality.score).toBe(57.5);
  });

  it('reads a database at an older schema through a migrated temporary copy, leaving the original as it was', async () => {
    const { default: Database } = await import('better-sqlite3');
    const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-qbaseline-old-'));
    try {
      const oldFile = path.join(oldDir, 'insight.db');
      fs.copyFileSync(dbFile, oldFile);
      const w = new Database(oldFile);
      w.prepare("UPDATE schema_meta SET value = '41' WHERE key = 'schema_version'").run();
      w.close();
      const before = sha256(oldFile);
      const out = execFileSync(process.execPath, [SCRIPT, oldFile], { encoding: 'utf8' });
      expect(out).toMatch(/schema 41/);
      expect(out).toMatch(/Quality score:\s+57\.50/);
      expect(sha256(oldFile)).toBe(before);
      const r = new Database(oldFile, { readonly: true });
      expect(r.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe('41');
      r.close();
    } finally {
      fs.rmSync(oldDir, { recursive: true, force: true });
    }
  });

  it('exits non-zero with usage when no database is given or the file is missing', () => {
    expect(() => execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', stdio: 'pipe' })).toThrow(/Usage/);
    expect(() => execFileSync(process.execPath, [SCRIPT, path.join(userDataPath, 'nope.db')], { encoding: 'utf8', stdio: 'pipe' })).toThrow();
  });
});
