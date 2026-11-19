// Incremental history and blame, plus the history range (TREND-002, epic 14
// FR-087 / FR-092). Drives the real stages against a small fixture git
// repository built in a temp dir:
//   - a second run reads only the commits not already in raw_commit;
//   - a rebased / force-pushed HEAD (known tip no longer an ancestor) falls
//     back to a full, correct read;
//   - the history range is recorded in raw_snapshot.history_since and the
//     window-based transforms (churn, ownership commit counts) honour it;
//   - blame runs only for files whose blob changed since the previous snapshot.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runGitSync, runGitSyncToFile } from '../../../src/shared/git/gitRunner.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import {
  extractHistoryStage,
  runExtractHistory,
  historyWindowStart,
} from '../../../src/worker/stages/extractHistory.js';
import { loadFileChurn } from '../../../src/worker/transform/churn.js';
import { authorCommitCounter } from '../../../src/worker/transform/ownership.js';
import { runExtractBlame } from '../../../src/worker/stages/extractBlame.js';
import { makeTempDb, seedCommit } from '../main/queries/seedInsightDb.js';

const ANN = { name: 'Ann Author', email: 'ann@example.com' };
const BOB = { name: 'Bob Builder', email: 'bob@example.com' };

const DAY = 24 * 60 * 60;
const T0 = Date.UTC(2026, 0, 15, 12, 0, 0) / 1000; // 2026-01-15 12:00 UTC

function git(dir, args, { author = ANN, time = T0 } = {}) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
      GIT_COMMITTER_DATE: `${time} +0000`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-inc-history-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

/** Writes `files` (path → content), commits them and returns the new sha. */
function commit(dir, files, message, opts = {}) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  git(dir, ['add', '-A'], opts);
  git(dir, ['commit', '-q', '--allow-empty', '-m', message], opts);
  return git(dir, ['rev-parse', 'HEAD']);
}

/** Records every git log call's arguments while running the real git. */
function spyGit() {
  const logs = [];
  return {
    logs,
    deps: {
      runGitSync: (args, opts) => runGitSync(args, opts),
      runGitSyncToFile: (args, opts) => (args[0] === 'log' && logs.push(args), runGitSyncToFile(args, opts)),
    },
  };
}

describe('extractHistory · incremental read (FR-087)', () => {
  let dir;
  let userDataPath;
  let db;

  beforeEach(() => {
    dir = makeRepo();
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  /** Runs extract_history through the runner for `headSha`, with spied git. */
  const run = (headSha, startRun = {}) => {
    const spy = spyGit();
    let result;
    const stage = { ...extractHistoryStage, run: (ctx) => (result = runExtractHistory(ctx, spy.deps)) };
    const out = runPipeline({
      db,
      stages: [stage],
      startRun: { repoPath: dir, repoId: repoId(dir), headSha, branch: 'main', ...startRun },
    });
    return { out, result, logs: spy.logs };
  };

  it('a second run parses only the commits not already in raw_commit', () => {
    commit(dir, { 'a.txt': '1\n' }, 'c1', { time: T0 });
    commit(dir, { 'a.txt': '1\n2\n' }, 'c2', { time: T0 + DAY });
    const c3 = commit(dir, { 'b.txt': 'b\n' }, 'c3', { time: T0 + 2 * DAY });

    const first = run(c3);
    expect(first.out.status).toBe('done');
    expect(first.result.stats.commitsRead).toBe(3);
    expect(first.result.stats.incremental).toBe(false);
    expect(count('raw_commit')).toBe(3);

    commit(dir, { 'a.txt': '1\n2\n3\n' }, 'c4', { time: T0 + 3 * DAY });
    const c5 = commit(dir, { 'c.txt': 'c\n' }, 'c5', { time: T0 + 4 * DAY, author: BOB });

    const second = run(c5);
    expect(second.out.status).toBe('done');
    expect(second.result.stats.commitsRead).toBe(2);
    expect(second.result.stats.incremental).toBe(true);
    // git log is bounded below by the known tip.
    expect(second.logs).toHaveLength(1);
    expect(second.logs[0]).toContain(`^${c3}`);
    expect(count('raw_commit')).toBe(5);
    expect(db.prepare('SELECT parent_shas FROM raw_commit WHERE sha = ?').pluck().get(c5)).not.toBe('');
    expect(db.prepare("SELECT count(*) FROM raw_author WHERE name = 'Bob Builder'").pluck().get()).toBe(1);

    // Re-analysing the same commit reads nothing new.
    const third = run(c5);
    expect(third.out.status).toBe('done');
    expect(third.result.stats.commitsRead).toBe(0);
    expect(count('raw_commit')).toBe(5);
  });

  it('does not trust a tip whose extract_history did not finish', () => {
    commit(dir, { 'a.txt': '1\n' }, 'c1', { time: T0 });
    const c2 = commit(dir, { 'a.txt': '1\n2\n' }, 'c2', { time: T0 + DAY });
    run(c2);
    // A later run on c2 failed part-way: its history may be incomplete.
    db.prepare("UPDATE pipeline_stage SET status = 'failed' WHERE stage = 'extract_history'").run();
    const c3 = commit(dir, { 'a.txt': '1\n2\n3\n' }, 'c3', { time: T0 + 2 * DAY });
    const again = run(c3);
    expect(again.result.stats.incremental).toBe(false);
    expect(again.result.stats.commitsRead).toBe(3);
  });

  it('falls back to a full, correct read when the known tip is no longer an ancestor of HEAD (rebase / force-push)', () => {
    const c1 = commit(dir, { 'a.txt': '1\n' }, 'c1', { time: T0 });
    commit(dir, { 'a.txt': '1\n2\n' }, 'c2', { time: T0 + DAY });
    const c3 = commit(dir, { 'b.txt': 'b\n' }, 'c3', { time: T0 + 2 * DAY });
    expect(run(c3).result.stats.commitsRead).toBe(3);

    // Rewrite history: drop c2 and c3, then commit something else on c1.
    git(dir, ['reset', '-q', '--hard', c1]);
    const r2 = commit(dir, { 'z.txt': 'z\n' }, 'rewritten', { time: T0 + 5 * DAY, author: BOB });

    const after = run(r2);
    expect(after.out.status).toBe('done');
    expect(after.out.stages[0].status).toBe('done');
    expect(after.result.stats.incremental).toBe(false);
    expect(after.logs[0].some((a) => a.startsWith('^'))).toBe(false);
    expect(after.result.stats.commitsRead).toBe(2);
    const row = db.prepare('SELECT parent_shas FROM raw_commit WHERE sha = ?').get(r2);
    expect(row.parent_shas).toBe(c1);
    expect(db.prepare("SELECT count(*) FROM raw_commit_file WHERE commit_sha = ? AND path = 'z.txt'").pluck().get(r2)).toBe(1);
  });

  it('falls back to a full read when a known tip object is gone from the repository', () => {
    commit(dir, { 'a.txt': '1\n' }, 'c1', { time: T0 });
    const c2 = commit(dir, { 'a.txt': '1\n2\n' }, 'c2', { time: T0 + DAY });
    run(c2);
    // A tip analysed earlier whose commit no longer exists (gc'd after a force-push).
    const ghost = 'e'.repeat(40);
    const authorId = db.prepare('SELECT id FROM raw_author LIMIT 1').pluck().get();
    db.prepare(
      "INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject) VALUES (?, ?, ?, 1, 1, '', 'ghost')",
    ).run(ghost, authorId, authorId);
    db.prepare("INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, 'x', 1, 1)").run(ghost);
    const runId = Number(db.prepare("INSERT INTO pipeline_run (commit_sha, started_at, status) VALUES (?, 1, 'done')").run(ghost).lastInsertRowid);
    db.prepare("INSERT INTO pipeline_stage (run_id, stage, status) VALUES (?, 'extract_history', 'done')").run(runId);

    const c3 = commit(dir, { 'a.txt': '1\n2\n3\n' }, 'c3', { time: T0 + 2 * DAY });
    const out = run(c3);
    expect(out.out.status).toBe('done');
    expect(out.out.stages[0].status).toBe('done');
    // c2 is still a valid ancestor tip; the ghost is ignored rather than crashing git log.
    expect(out.logs[0]).not.toContain(`^${ghost}`);
    expect(out.result.stats.commitsRead).toBe(1);
  });
});

describe('extractHistory · history range (FR-092)', () => {
  let dir;
  let userDataPath;
  let db;
  let shas;

  beforeEach(() => {
    dir = makeRepo();
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(dir, { userDataPath });
    // a.txt is touched on Jan 15 (Ann), Mar 1 (Bob) and Jun 1 (Ann); HEAD is Jun 1.
    const jan = T0;
    const mar = Date.UTC(2026, 2, 1, 12) / 1000;
    const jun = Date.UTC(2026, 5, 1, 12) / 1000;
    shas = {
      jan: commit(dir, { 'a.txt': '1\n' }, 'jan', { time: jan }),
      mar: commit(dir, { 'a.txt': '1\n2\n' }, 'mar', { time: mar, author: BOB }),
      jun: commit(dir, { 'a.txt': '1\n2\n3\n' }, 'jun', { time: jun }),
    };
    shas.times = { jan, mar, jun };
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = (startRun = {}) =>
    runPipeline({
      db,
      stages: [extractHistoryStage],
      startRun: { repoPath: dir, repoId: repoId(dir), headSha: shas.jun, branch: 'main', ...startRun },
    });
  const since = () => db.prepare('SELECT history_since FROM raw_snapshot WHERE commit_sha = ?').pluck().get(shas.jun);

  it('historyWindowStart subtracts calendar months in UTC, clamping to the month end', () => {
    const t = Date.UTC(2026, 4, 31, 10, 30) / 1000; // 31 May 2026
    expect(historyWindowStart(t, 3)).toBe(Date.UTC(2026, 1, 28, 10, 30) / 1000);
    expect(historyWindowStart(t, 12)).toBe(Date.UTC(2025, 4, 31, 10, 30) / 1000);
    expect(historyWindowStart(t, 24)).toBe(Date.UTC(2024, 4, 31, 10, 30) / 1000);
    expect(historyWindowStart(t, null)).toBeNull();
  });

  it('leaves history_since NULL for full history (the default)', () => {
    expect(run().status).toBe('done');
    expect(since()).toBeNull();
  });

  it('writes the window start to raw_snapshot.history_since, measured back from the analysed commit', () => {
    expect(run({ historyMonths: 3 }).status).toBe('done');
    expect(since()).toBe(Date.UTC(2026, 2, 1, 12) / 1000);
    // Changing the range back to full history clears it.
    run({ historyMonths: null });
    expect(since()).toBeNull();
  });

  it('rejects an invalid range before the run starts', () => {
    expect(() => run({ historyMonths: -1 })).toThrow(TypeError);
    expect(() => run({ historyMonths: 'all' })).toThrow(TypeError);
  });

  it('churn and ownership commit counts honour history_since (FR-092)', () => {
    run({ historyMonths: 3 }); // window starts 1 Mar: the jan commit is outside it
    const counter = authorCommitCounter(['a.txt']);
    const churn = loadFileChurn(db, { commitSha: shas.jun, headPaths: ['a.txt'], onTouch: counter.onTouch });
    expect(churn.get('a.txt').churnCommits).toBe(2);
    expect(churn.get('a.txt').firstCommitAt).toBe(shas.times.mar);
    const byAuthor = [...counter.counts.get('a.txt').values()].sort();
    expect(byAuthor).toEqual([1, 1]);

    // Full history again: the same transforms recompute over every commit.
    run({ historyMonths: null });
    const full = loadFileChurn(db, { commitSha: shas.jun, headPaths: ['a.txt'] });
    expect(full.get('a.txt').churnCommits).toBe(3);
    expect(full.get('a.txt').firstCommitAt).toBe(shas.times.jan);
  });
});

describe('extractBlame · only files whose blob changed (FR-087)', () => {
  const C1 = '1'.repeat(40);
  const C2 = '2'.repeat(40);
  const BLOB = { a: 'a1'.repeat(20), b1: 'b1'.repeat(20), b2: 'b2'.repeat(20) };
  const porcelain = (sha, n) =>
    Array.from({ length: n }, (_, i) => `${sha} ${i + 1} ${i + 1} 1\nauthor X\nfilename f\n\tline`).join('\n') + '\n';

  let t;
  beforeEach(() => {
    t = makeTempDb();
    const author = Number(t.db.prepare("INSERT INTO raw_author (name, email) VALUES ('X', 'x@example.com')").run().lastInsertRowid);
    const ins = t.db.prepare(
      "INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject) VALUES (?, ?, ?, 1, 1, ?, 's')",
    );
    ins.run(C1, author, author, '');
    ins.run(C2, author, author, C1);
  });
  afterEach(() => t.cleanup());

  it('the next snapshot blames only the changed file and reuses the unchanged file\'s rows', () => {
    const calls = [];
    const runBlames = (jobs, opts) => {
      calls.push(jobs.map((j) => j.path));
      for (const job of jobs) opts.onResult({ job, stdout: porcelain(opts.commitSha, 2) });
    };
    const { runId: run1 } = seedCommit(t.db, {
      commitSha: C1,
      files: [{ path: 'a.js', lines: 2, sha: BLOB.a }, { path: 'b.js', lines: 2, sha: BLOB.b1 }],
      stages: { extract_history: { status: 'done' } },
    });
    const first = runExtractBlame({ db: t.db, runId: run1, repoPath: t.repoPath, commitSha: C1 }, { runBlames });
    expect(calls[0]).toEqual(['a.js', 'b.js']);
    expect(first.stats).toEqual({ filesBlamed: 2, filesReused: 0 });
    const aRowsBefore = t.db.prepare("SELECT * FROM raw_blame_range WHERE path = 'a.js' ORDER BY start_line").all();

    const { runId: run2 } = seedCommit(t.db, {
      commitSha: C2,
      files: [{ path: 'a.js', lines: 2, sha: BLOB.a }, { path: 'b.js', lines: 2, sha: BLOB.b2 }],
      stages: { extract_history: { status: 'done' } },
    });
    const second = runExtractBlame({ db: t.db, runId: run2, repoPath: t.repoPath, commitSha: C2 }, { runBlames });
    expect(calls[1]).toEqual(['b.js']);
    expect(second.stats).toEqual({ filesBlamed: 1, filesReused: 1 });
    expect(t.db.prepare("SELECT * FROM raw_blame_range WHERE path = 'a.js' ORDER BY start_line").all()).toEqual(aRowsBefore);
    expect(t.db.prepare('SELECT count(*) FROM raw_blame_range WHERE blob_sha = ?').pluck().get(BLOB.b2)).toBe(1);
  });
});
