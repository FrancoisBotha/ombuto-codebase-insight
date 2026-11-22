// PIPE-008 (epic 32 §3): the independence table holds in the worker.
// - Extract history "Off for this repo": the commits already in raw_commit
//   still count as history, so Transform computes churn and co-change.
// - Secret scan "Off for this repo" with carried findings: Load reporting
//   still scores secrets and lists secret risks. The global Settings "off"
//   keeps leaving them out.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { extractHistoryStage } from '../../../src/worker/stages/extractHistory.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { depsSecretsStage } from '../../../src/worker/stages/depsSecrets.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { historyAvailable, loadFileChurn } from '../../../src/worker/transform/churn.js';
import { OFF_FOR_REPO_REASON } from '../../../src/shared/pipeline/stageSwitches.js';
import { makeTempDb, seedCommit, seedHistory, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const P1 = '1'.repeat(40);
const P2 = '2'.repeat(40);
const AWS_KEY = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');
const FIX = path.resolve(__dirname, '../../fixtures/lockfiles');
const read = (rel) => fs.readFileSync(path.join(FIX, rel), 'utf8');

describe('PIPE-008: stage independence in the worker', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  const run = ({ commitSha, stages, switches, ...extra }) =>
    runPipeline({
      db,
      stages,
      retention: false,
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: commitSha, branch: 'main', stages: switches ?? {}, ...extra },
    });
  const stageRow = (runId, stage) => db.prepare('SELECT status, error FROM pipeline_stage WHERE run_id = ? AND stage = ?').get(runId, stage);

  describe('Finding 1: Extract history off for this repo', () => {
    const seedRepoWithHistory = () => {
      seedCommit(db, {
        commitSha: COMMIT_A,
        files: [
          { path: 'src/a.js', content: 'export const a = 1;\n' },
          { path: 'src/b.js', content: 'export const b = 2;\n' },
        ],
        runStatus: null,
      });
      // The commit is already in raw_commit (an earlier run extracted it).
      seedHistory(db, [
        { sha: P1, committedAt: 1_699_000_000, subject: 'one', files: [{ path: 'src/a.js', changeType: 'A', added: 1 }, { path: 'src/b.js', changeType: 'A', added: 1 }] },
        { sha: P2, committedAt: 1_699_500_000, subject: 'two', parents: [P1], files: [{ path: 'src/a.js', added: 2 }, { path: 'src/b.js', added: 2 }] },
        { sha: COMMIT_A, committedAt: 1_700_000_000, subject: 'three', parents: [P2], files: [{ path: 'src/a.js', added: 3, deleted: 1 }, { path: 'src/b.js', added: 1 }] },
      ]);
    };

    it('historyAvailable counts a stage skipped with "Off for this repo" as available when the commit is in raw_commit', () => {
      seedRepoWithHistory();
      const runId = Number(db.prepare("INSERT INTO pipeline_run (commit_sha, started_at, status) VALUES (?, 1, 'running')").run(COMMIT_A).lastInsertRowid);
      db.prepare("INSERT INTO pipeline_stage (run_id, stage, status, error) VALUES (?, 'extract_history', 'skipped', ?)").run(runId, OFF_FOR_REPO_REASON);
      expect(historyAvailable(db, COMMIT_A, runId)).toBe(true);
      // Still not available when the commit was never extracted.
      expect(historyAvailable(db, COMMIT_B, runId)).toBe(false);
    });

    it('still treats a shallow / failed Extract history as unavailable', () => {
      seedRepoWithHistory();
      const runId = Number(db.prepare("INSERT INTO pipeline_run (commit_sha, started_at, status) VALUES (?, 1, 'running')").run(COMMIT_A).lastInsertRowid);
      db.prepare("INSERT INTO pipeline_stage (run_id, stage, status, error) VALUES (?, 'extract_history', 'skipped', 'Shallow clone')").run(runId);
      expect(historyAvailable(db, COMMIT_A, runId)).toBe(false);
      expect(loadFileChurn(db, { commitSha: COMMIT_A, runId, headPaths: ['src/a.js'] })).toBeNull();
    });

    it('a run with Extract history off at a commit already in raw_commit still computes churn and co-change', () => {
      seedRepoWithHistory();
      const result = run({ commitSha: COMMIT_A, stages: [extractHistoryStage, transformStage], switches: { extract_history: false } });
      expect(result.status).toBe('done');
      expect(stageRow(result.runId, 'extract_history')).toMatchObject({ status: 'skipped', error: OFF_FOR_REPO_REASON });
      expect(stageRow(result.runId, 'transform').status).toBe('done');

      const churn = db
        .prepare('SELECT path, churn_commits, churn_lines FROM metric_file WHERE commit_sha = ? ORDER BY path')
        .all(COMMIT_A);
      expect(churn).toEqual([
        { path: 'src/a.js', churn_commits: 3, churn_lines: 7 },
        { path: 'src/b.js', churn_commits: 3, churn_lines: 4 },
      ]);
      const pairs = db.prepare('SELECT path_a, path_b, co_commits FROM metric_cochange WHERE commit_sha = ?').all(COMMIT_A);
      expect(pairs).toEqual([{ path_a: 'src/a.js', path_b: 'src/b.js', co_commits: 3 }]);
    });
  });

  describe('Finding 2: Secret scan off for this repo with carried findings', () => {
    const FILES = [
      { path: 'package.json', content: read('npm/package.json') },
      { path: 'package-lock.json', content: read('npm/package-lock.json') },
      { path: 'src/config.js', content: `export const key = '${AWS_KEY}';\n` },
    ];
    const STAGES = [transformStage, depsSecretsStage, loadReportingStage];
    const secretsSubscore = (sha) => db.prepare("SELECT score FROM report_subscore WHERE commit_sha = ? AND score_key = 'secrets'").get(sha);
    const secretRisks = (sha) => db.prepare("SELECT title FROM report_risk WHERE commit_sha = ? AND category = 'secret'").all(sha);

    it('passes secretFindingsCarried to Load reporting when the findings were carried', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: [depsSecretsStage] });
      seedCommit(db, { commitSha: COMMIT_B, files: FILES, runStatus: null });
      let seen = null;
      const spy = { id: 'load_reporting', label: 'Load reporting', run: (ctx) => ((seen = ctx), 0) };
      run({ commitSha: COMMIT_B, stages: [depsSecretsStage, spy], switches: { secret_scan: false } });
      expect(seen.secretScan).toBe(true);
      expect(seen.secretFindingsCarried).toBe(true);
    });

    it('the report at the new commit has the secrets sub-score and secret risks', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
      const first = run({ commitSha: COMMIT_A, stages: STAGES });
      expect(first.status).toBe('done');
      expect(secretsSubscore(COMMIT_A)).toBeDefined();
      expect(secretRisks(COMMIT_A).length).toBeGreaterThan(0);

      seedCommit(db, { commitSha: COMMIT_B, files: FILES, runStatus: null });
      const second = run({ commitSha: COMMIT_B, stages: STAGES, switches: { secret_scan: false } });
      expect(second.status).toBe('done');
      expect(second.stageSwitches.secret_scan).toEqual({ state: 'carried', fromCommit: COMMIT_A });
      expect(secretsSubscore(COMMIT_B)).toEqual(secretsSubscore(COMMIT_A));
      expect(secretRisks(COMMIT_B)).toEqual(secretRisks(COMMIT_A));
    });

    it('runLoadReporting reports carried findings even when handed secretScan false', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: [transformStage, depsSecretsStage] });
      db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A, secretScan: false, secretFindingsCarried: true }))();
      expect(secretsSubscore(COMMIT_A)).toBeDefined();
      expect(secretRisks(COMMIT_A).length).toBeGreaterThan(0);
    });

    it('keeps the global Settings "off" behaviour: no secrets sub-score and no secret risks', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: STAGES });
      seedCommit(db, { commitSha: COMMIT_B, files: FILES, runStatus: null });
      const result = run({ commitSha: COMMIT_B, stages: STAGES, secretScan: false });
      expect(result.status).toBe('done');
      expect(result.stageSwitches.secret_scan.state).toBe('off_global');
      expect(secretsSubscore(COMMIT_B)).toBeUndefined();
      expect(secretRisks(COMMIT_B)).toEqual([]);
    });
  });
});
