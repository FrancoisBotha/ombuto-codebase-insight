// scripts/dependency-baseline.mjs (DEPCK-006, epic 47 closeout): the
// dependency check figures of a stored insight.db — the deps_secrets stage
// duration and warning, registry-checked direct dependencies, both
// not-checked counts, the dependencies sub-score detail and the shareable
// report's Outdated packages sentence and first rows — opened read-only.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { dependencyBaseline, formatDependencyBaseline } from '../../../scripts/dependency-baseline.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/dependency-baseline.mjs');
const SHA = 'c'.repeat(40);
const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

describe('dependency-baseline', () => {
  let repoDir;
  let userDataPath;
  let dbFile;

  beforeAll(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-deps-repo-'));
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-deps-ud-'));
    const db = openInsightDb(repoDir, { userDataPath });
    db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)').run(SHA, 'main', 1, 1);
    const runId = db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, ?, ?, ?)').run(SHA, 100, 500, 'done').lastInsertRowid;
    db.prepare('INSERT INTO pipeline_stage (run_id, stage, status, started_at, finished_at, error) VALUES (?, ?, ?, ?, ?, ?)').run(
      runId,
      'deps_secrets',
      'done',
      200,
      446,
      'Registry lookups: 2 of 6 packages not checked (npm registry: stopped after 240 s (time budget); the rest are checked on a later run)',
    );
    const dep = db.prepare(
      `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
                                      latest_version, is_outdated, major_behind, is_deprecated, license, license_flag)
       VALUES (?, 'package-lock.json', 'npm', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'MIT', 'ok')`,
    );
    // direct runtime, outdated by 1 major
    dep.run(SHA, 'react', '17.0.0', 1, 0, 'checked', 'checked', '19.0.0', 1, 2);
    // direct dev, outdated
    dep.run(SHA, 'vite', '4.0.0', 1, 1, 'checked', 'checked', '6.0.0', 1, 2);
    // transitive, many majors behind (sorted after the direct ones)
    dep.run(SHA, '@pnpm/x', '1.0.0', 0, 0, 'checked', 'checked', '1100.0.0', 1, 1099);
    // transitive, up to date
    dep.run(SHA, 'tslib', '2.6.0', 0, 0, 'checked', 'checked', '2.6.0', 0, 0);
    // registry-unchecked transitive packages
    db.prepare(
      `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status)
       VALUES (?, 'package-lock.json', 'npm', ?, '1.0.0', 0, ?, ?, 'not_checked')`,
    ).run(SHA, 'left-pad', 0, 'checked');
    db.prepare(
      `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status)
       VALUES (?, 'package-lock.json', 'npm', ?, '1.0.0', 0, ?, ?, 'not_checked')`,
    ).run(SHA, 'right-pad', 1, 'not_checked');

    db.prepare(
      `INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count, author_count,
                                    active_author_count, languages, test_file_count, source_file_count, untested_file_count)
       VALUES (?, 1, 90, 'provisional-9', 1, 10, 1, 1, 1, '{}', 0, 0, 0)`,
    ).run(SHA);
    db.prepare("INSERT INTO report_subscore (commit_sha, score_key, score, weight, detail) VALUES (?, 'dependencies', 93.5, 0.15, ?)").run(
      SHA,
      JSON.stringify({ packages: 6, not_checked: 1, registry_not_checked: 2, registry_not_checked_direct: 0 }),
    );
    db.close();
    dbFile = insightDbPath(repoId(repoDir), { userDataPath });
  });

  afterAll(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const open = async () => {
    const { default: Database } = await import('better-sqlite3');
    return new Database(dbFile, { readonly: true, fileMustExist: true });
  };

  it('reports the deps_secrets stage duration in seconds and its warning', async () => {
    const db = await open();
    try {
      const b = dependencyBaseline(db);
      expect(b.commitSha).toBe(SHA);
      expect(b.stage).toEqual({
        status: 'done',
        durationSeconds: 246,
        warning: expect.stringContaining('2 of 6 packages not checked'),
      });
    } finally {
      db.close();
    }
  });

  it('counts registry-checked direct dependencies and both not-checked counts', async () => {
    const db = await open();
    try {
      const b = dependencyBaseline(db);
      expect(b.packages).toEqual({ total: 6, direct: 2, advisoryNotChecked: 1, registryNotChecked: 2 });
      expect(b.direct).toEqual({ total: 2, registryChecked: 2, registryNotChecked: [] });
    } finally {
      db.close();
    }
  });

  it('reads the dependencies sub-score and its registry_not_checked detail', async () => {
    const db = await open();
    try {
      const { score } = dependencyBaseline(db);
      expect(score.score).toBe(93.5);
      expect(score.registry_not_checked).toBe(2);
      expect(score.registry_not_checked_direct).toBe(0);
    } finally {
      db.close();
    }
  });

  it('builds the shareable report and returns its Outdated packages sentence and first rows with isDirect', async () => {
    const db = await open();
    try {
      const { report } = dependencyBaseline(db, { top: 3 });
      expect(report.registryNotChecked).toBe(2);
      expect(report.checkSentence).toContain('2 not checked against the registry');
      expect(report.checkSentence).toContain('1 not checked for advisories');
      expect(report.outdated.map((r) => [r.package, r.isDirect])).toEqual([
        ['react', true],
        ['vite', true],
        ['@pnpm/x', false],
      ]);
      expect(report.leadingDirect).toBe(2);
    } finally {
      db.close();
    }
  });

  it('formats a readable summary', async () => {
    const db = await open();
    try {
      const text = formatDependencyBaseline(dependencyBaseline(db));
      expect(text).toContain('deps_secrets: done in 246 s');
      expect(text).toContain('direct dependencies registry-checked: 2 of 2');
      expect(text).toContain('registry_not_checked: 2');
    } finally {
      db.close();
    }
  });

  it('runs from the command line with --json and never writes to the database', () => {
    const before = sha256(dbFile);
    const out = execFileSync(process.execPath, [SCRIPT, dbFile, '--json'], { encoding: 'utf8' });
    const parsed = JSON.parse(out);
    expect(parsed.packages.registryNotChecked).toBe(2);
    expect(parsed.report.registryNotChecked).toBe(parsed.score.registry_not_checked);
    expect(sha256(dbFile)).toBe(before);
  });
});
