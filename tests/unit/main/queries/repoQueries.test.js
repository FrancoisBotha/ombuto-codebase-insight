// Read-only repo / run queries for the title bar, sidebar footer, status bar
// and Indexing screen: repo info, completed-run lookup (FR-009) and run status.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getRepoInfo, findCompletedRun, findLastCompletedRun, getRunStatus } from '../../../../src/main/queries/repoQueries.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

describe('repoQueries', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  it('getRepoInfo returns branch, HEAD sha, analysed time, file count and the last run for a commit', () => {
    seedCommit(t.db, {
      commitSha: COMMIT_A,
      branch: 'main',
      committedAt: 1_700_000_000,
      analysedAt: 1_700_000_100,
      files: [{ path: 'a.js', lines: 1 }, { path: 'b.js', lines: 2 }, { path: 'c/d.js', lines: 3 }],
    });
    const info = getRepoInfo(t.db, COMMIT_A);
    expect(info).toMatchObject({
      commitSha: COMMIT_A,
      branch: 'main',
      committedAt: 1_700_000_000,
      analysedAt: 1_700_000_100,
      fileCount: 3,
    });
    expect(info.lastRun).toMatchObject({ status: 'done', commitSha: COMMIT_A });
    expect(typeof info.lastRun.runId).toBe('number');
  });

  it('getRepoInfo returns null for a commit that was never analysed', () => {
    expect(getRepoInfo(t.db, COMMIT_A)).toBeNull();
  });

  it('findCompletedRun finds the latest done run for exactly that commit (FR-009)', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'failed', runError: 'boom' });
    expect(findCompletedRun(t.db, COMMIT_A)).toBeNull();

    const { runId } = seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'done' });
    const found = findCompletedRun(t.db, COMMIT_A);
    expect(found).toMatchObject({ runId, commitSha: COMMIT_A, status: 'done' });
    expect(typeof found.finishedAt).toBe('number');

    // A different HEAD has no completed run → caller starts a new run.
    expect(findCompletedRun(t.db, COMMIT_B)).toBeNull();
    seedCommit(t.db, { commitSha: COMMIT_B, files: [{ path: 'z.js', lines: 1 }], runStatus: 'running' });
    expect(findCompletedRun(t.db, COMMIT_B)).toBeNull();
  });

  it('findCompletedRun and findLastCompletedRun return the exclusions the run applied (EXCL-003)', () => {
    const a = seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'done' });
    expect(findCompletedRun(t.db, COMMIT_A).exclusions).toEqual([]);
    t.db.prepare('UPDATE pipeline_run SET exclusions = ? WHERE id = ?').run(JSON.stringify(['vendor/', '*.min.js']), a.runId);
    expect(findCompletedRun(t.db, COMMIT_A).exclusions).toEqual(['vendor/', '*.min.js']);

    // Latest done run of any commit; running / failed runs are ignored.
    expect(findLastCompletedRun(t.db)).toMatchObject({ runId: a.runId, commitSha: COMMIT_A, exclusions: ['vendor/', '*.min.js'] });
    const b = seedCommit(t.db, { commitSha: COMMIT_B, files: [{ path: 'b.js', lines: 1 }], runStatus: 'done' });
    seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'failed', runError: 'x' });
    expect(findLastCompletedRun(t.db)).toMatchObject({ runId: b.runId, commitSha: COMMIT_B, exclusions: [] });
  });

  it('findLastCompletedRun is null with no completed run, and a corrupt exclusions value reads as []', () => {
    expect(findLastCompletedRun(t.db)).toBeNull();
    const a = seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'done' });
    t.db.prepare("UPDATE pipeline_run SET exclusions = 'not json' WHERE id = ?").run(a.runId);
    expect(findLastCompletedRun(t.db).exclusions).toEqual([]);
  });

  it('findLastCompletedRun returns the run excluded_files count, null until counted (EXCL-004)', () => {
    const a = seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'done' });
    t.db.prepare('UPDATE pipeline_run SET excluded_files = NULL WHERE id = ?').run(a.runId);
    expect(findLastCompletedRun(t.db).excludedFiles).toBeNull();
    t.db.prepare('UPDATE pipeline_run SET excluded_files = 7 WHERE id = ?').run(a.runId);
    expect(findLastCompletedRun(t.db).excludedFiles).toBe(7);
  });

  it('getRunStatus returns the run row with every stage, by id or latest', () => {
    const first = seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'failed', runError: 'disk full' });
    const second = seedCommit(t.db, { commitSha: COMMIT_B, files: [{ path: 'b.js', lines: 1 }], runStatus: 'running' });

    const latest = getRunStatus(t.db);
    expect(latest).toMatchObject({ runId: second.runId, commitSha: COMMIT_B, status: 'running', error: null, finishedAt: null });
    expect(latest.stages.map((s) => s.stage)).toEqual([
      'extract_files',
      'extract_history',
      'transform',
      'deps_secrets',
      'load_reporting',
      'ai_enrichment',
    ]);
    expect(latest.stages[0]).toMatchObject({ status: 'running', rowsWritten: 1 });
    expect(latest.stages[1]).toMatchObject({ status: 'pending' });

    const failed = getRunStatus(t.db, first.runId);
    expect(failed).toMatchObject({ runId: first.runId, status: 'failed', error: 'disk full' });
    expect(failed.stages[0]).toMatchObject({ stage: 'extract_files', status: 'failed', error: 'disk full' });
    expect(typeof failed.startedAt).toBe('number');
  });

  it('getRunStatus is null when there is no run', () => {
    expect(getRunStatus(t.db)).toBeNull();
    expect(getRunStatus(t.db, 999)).toBeNull();
    expect(getRunStatus(t.db, null, { commitSha: COMMIT_A })).toBeNull();
  });

  it('getRunStatus returns run start/finish times and per-stage durations (PIPE-002)', () => {
    const { runId } = seedCommit(t.db, { commitSha: COMMIT_A, analysedAt: 1_700_000_100, files: [{ path: 'a.js', lines: 1 }] });
    t.db.prepare("UPDATE pipeline_stage SET started_at = 1700000100, finished_at = 1700000103 WHERE run_id = ? AND stage = 'extract_files'").run(runId);
    t.db.prepare("UPDATE pipeline_stage SET started_at = NULL, finished_at = NULL WHERE run_id = ? AND stage = 'transform'").run(runId);
    const status = getRunStatus(t.db, runId);
    expect(status).toMatchObject({ startedAt: 1_700_000_100, finishedAt: 1_700_000_105, durationMs: 5000 });
    const byStage = Object.fromEntries(status.stages.map((s) => [s.stage, s]));
    expect(byStage.extract_files).toMatchObject({ startedAt: 1_700_000_100, finishedAt: 1_700_000_103, durationMs: 3000 });
    expect(byStage.transform.durationMs).toBeNull();
  });

  it('getRunStatus with a running run has no run duration yet', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }], runStatus: 'running' });
    const status = getRunStatus(t.db);
    expect(status.durationMs).toBeNull();
    expect(status.stages[0].durationMs).toBeNull();
  });

  it('getRunStatus scoped to a commit returns that commit\'s last run (the open commit at rest)', () => {
    const a = seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'a.js', lines: 1 }] });
    seedCommit(t.db, { commitSha: COMMIT_B, files: [{ path: 'b.js', lines: 1 }], runStatus: 'failed', runError: 'x' });
    expect(getRunStatus(t.db).commitSha).toBe(COMMIT_B);
    const scoped = getRunStatus(t.db, null, { commitSha: COMMIT_A });
    expect(scoped).toMatchObject({ runId: a.runId, commitSha: COMMIT_A, status: 'done' });
    expect(scoped.stages.length).toBeGreaterThan(0);
  });
});
