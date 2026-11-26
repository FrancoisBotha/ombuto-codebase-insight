// scripts/deadcode-baseline.mjs (DEADC-001): the dead-code baseline of a
// stored insight.db — findings by reason, by possible_dynamic_use and by top
// folder for the latest analysed commit, opened read-only with better-sqlite3.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { deadCodeBaseline, formatBaseline } from '../../../scripts/deadcode-baseline.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/deadcode-baseline.mjs');
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

/** [path, reason, possible_dynamic_use] per finding of the latest commit. */
const LATEST = [
  ['src/worker/a.js', 'unreferenced_export', 0],
  ['src/worker/a.js', 'unreferenced_export', 1],
  ['src/worker/b.js', 'unused_private', 0],
  ['src/main/c.js', 'unreferenced_export', 0],
  ['src/main/deep/d.js', 'unimported_file', 0],
  ['tests/fixtures/e.js', 'unreferenced_export', 0],
  ['root.js', 'unused_private', 0],
];

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

describe('deadcode-baseline', () => {
  let repoDir;
  let userDataPath;
  let dbFile;

  beforeAll(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-baseline-repo-'));
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-baseline-ud-'));
    const db = openInsightDb(repoDir, { userDataPath });
    const snap = db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)');
    snap.run(OLD, 'main', 1, 1);
    snap.run(NEW, 'main', 2, 2);
    const run = db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, ?, ?, ?)');
    run.run(OLD, 1, 2, 'done');
    run.run(NEW, 3, 4, 'done');
    const ins = db.prepare('INSERT INTO metric_dead_code (commit_sha, path, symbol_id, reason, possible_dynamic_use) VALUES (?, ?, NULL, ?, ?)');
    for (const [p, reason, flag] of LATEST) ins.run(NEW, p, reason, flag);
    for (let i = 0; i < 5; i++) ins.run(OLD, `old/f${i}.js`, 'unused_private', 0);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    dbFile = insightDbPath(repoId(repoDir), { userDataPath });
  });
  afterAll(() => {
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  it('reports the latest analysed commit by reason, possible_dynamic_use and top folder', async () => {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(dbFile, { readonly: true });
    try {
      const report = deadCodeBaseline(db, { depth: 2 });
      expect(report.commitSha).toBe(NEW);
      expect(report.total).toBe(7);
      expect(report.byReason).toEqual([
        { reason: 'unreferenced_export', count: 4 },
        { reason: 'unused_private', count: 2 },
        { reason: 'unimported_file', count: 1 },
      ]);
      expect(report.byDynamicUse).toEqual([
        { reason: 'unimported_file', possibleDynamicUse: 0, count: 1 },
        { reason: 'unreferenced_export', possibleDynamicUse: 0, count: 3 },
        { reason: 'unreferenced_export', possibleDynamicUse: 1, count: 1 },
        { reason: 'unused_private', possibleDynamicUse: 0, count: 2 },
      ]);
      expect(report.topFolders).toEqual([
        { folder: 'src/worker', count: 3 },
        { folder: 'src/main', count: 2 },
        { folder: '.', count: 1 },
        { folder: 'tests/fixtures', count: 1 },
      ]);
      expect(report.inTestPaths).toEqual([{ reason: 'unreferenced_export', count: 1 }]);
    } finally {
      db.close();
    }
  });

  it('reports a named commit when asked', async () => {
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(dbFile, { readonly: true });
    try {
      const report = deadCodeBaseline(db, { commitSha: OLD });
      expect(report.total).toBe(5);
      expect(report.byReason).toEqual([{ reason: 'unused_private', count: 5 }]);
      expect(formatBaseline(report)).toContain(OLD);
    } finally {
      db.close();
    }
  });

  it('prints the baseline from the command line without changing the database', () => {
    const before = sha256(dbFile);
    const out = execFileSync(process.execPath, [SCRIPT, dbFile], { encoding: 'utf8' });
    expect(out).toContain(NEW);
    expect(out).toMatch(/Total findings:\s+7/);
    expect(out).toMatch(/unreferenced_export\s+4/);
    expect(out).toMatch(/possible_dynamic_use/);
    expect(out).toMatch(/src\/worker\s+3/);
    expect(sha256(dbFile)).toBe(before);
  });

  it('exits non-zero with usage when no database is given or the file is missing', () => {
    expect(() => execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', stdio: 'pipe' })).toThrow(/Usage/);
    expect(() => execFileSync(process.execPath, [SCRIPT, path.join(userDataPath, 'nope.db')], { encoding: 'utf8', stdio: 'pipe' })).toThrow();
  });
});
