// Extract history · mailmap facts (epic 46 FR-223, AUTHID-003). After commits
// are read, the stage runs one `git check-mailmap --stdin` for every raw_author
// row and stores what it returns in mailmap_name / mailmap_email (NULL in both
// when the author maps to itself). Runs on every analysis, incremental or not;
// a failing check-mailmap keeps the previous values and warns. Integration
// tests against temporary git repositories.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { GitError, READ_ONLY_SUBCOMMANDS, runGitSync, runGitSyncToFile } from '../../../src/shared/git/gitRunner.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { extractHistoryStage, gitLogArgs, runExtractHistory } from '../../../src/worker/stages/extractHistory.js';

// Ann commits from two addresses that .mailmap maps to her work identity; she
// also commits as that identity itself. Bob is not in .mailmap.
const ANN_HOME = { name: 'ann', email: 'ann@home.org' };
const ANN_OLD = { name: 'A. Lee', email: 'a.lee@old.org' };
const ANN_WORK = { name: 'Ann Lee', email: 'ann@corp.com' };
const BOB = { name: 'Bob Builder', email: 'bob@example.com' };

const MAILMAP = 'Ann Lee <ann@corp.com> <ann@home.org>\nAnn Lee <ann@corp.com> <a.lee@old.org>\n';

function git(dir, args, { author = BOB, time = 1_700_000_000 } = {}) {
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
      GIT_COMMITTER_DATE: `${time + 30} +0000`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** A repository with one commit per author; `.mailmap` is committed when given. */
function makeRepo({ mailmap = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-mailmap-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  let time = 1_700_000_000;
  for (const [i, author] of [ANN_HOME, ANN_OLD, ANN_WORK, BOB].entries()) {
    fs.writeFileSync(path.join(dir, `f${i}.txt`), `${i}\n`);
    if (i === 3 && mailmap !== null) fs.writeFileSync(path.join(dir, '.mailmap'), mailmap);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', `Commit ${i}`], { author, time });
    time += 1000;
  }
  return { dir, headSha: git(dir, ['rev-parse', 'HEAD']) };
}

describe('extractHistory · mailmap facts', () => {
  let repo;
  let userDataPath;
  let db;

  const open = (r) => {
    repo = r;
    db = openInsightDb(repo.dir, { userDataPath });
  };
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
  });
  afterEach(() => {
    if (db?.open) db.close();
    if (repo) fs.rmSync(repo.dir, { recursive: true, force: true });
    fs.rmSync(userDataPath, { recursive: true, force: true });
    repo = null;
    db = null;
  });

  const stage = (deps) => (deps ? { ...extractHistoryStage, run: (ctx) => runExtractHistory(ctx, deps) } : extractHistoryStage);
  const run = (deps) =>
    runPipeline({
      db,
      stages: [stage(deps)],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
    });
  const stageRow = (runId) => db.prepare("SELECT * FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_history'").get(runId);
  const mailmapOf = ({ name, email }) =>
    db.prepare('SELECT mailmap_name, mailmap_email FROM raw_author WHERE name = ? AND email = ?').get(name, email);
  const recordingDeps = (calls) => ({
    runGitSync: (args, opts) => (calls.push({ args, opts }), runGitSync(args, opts)),
    runGitSyncToFile: (args, opts) => (calls.push({ args, opts }), runGitSyncToFile(args, opts)),
  });

  it('runs one git check-mailmap --stdin for all raw_author rows and stores the mapped name and email', () => {
    open(makeRepo({ mailmap: MAILMAP }));
    const calls = [];
    const result = run(recordingDeps(calls));
    expect(result.status).toBe('done');

    const checks = calls.filter((c) => c.args[0] === 'check-mailmap');
    expect(checks).toHaveLength(1);
    expect(checks[0].args).toContain('--stdin');
    // Every raw_author row is on stdin, one contact per line.
    const input = String(checks[0].opts.input).split('\n').filter(Boolean);
    expect(input).toHaveLength(db.prepare('SELECT count(*) AS n FROM raw_author').get().n);
    for (const a of [ANN_HOME, ANN_OLD, ANN_WORK, BOB]) expect(input).toContain(`${a.name} <${a.email}>`);
    // It runs after the commits are read.
    expect(calls.findIndex((c) => c.args[0] === 'check-mailmap')).toBeGreaterThan(calls.findIndex((c) => c.args[0] === 'log'));

    // Two addresses mapped to one name and email.
    expect(mailmapOf(ANN_HOME)).toEqual({ mailmap_name: 'Ann Lee', mailmap_email: 'ann@corp.com' });
    expect(mailmapOf(ANN_OLD)).toEqual({ mailmap_name: 'Ann Lee', mailmap_email: 'ann@corp.com' });
    // Rows that map to themselves get NULL in both.
    expect(mailmapOf(ANN_WORK)).toEqual({ mailmap_name: null, mailmap_email: null });
    expect(mailmapOf(BOB)).toEqual({ mailmap_name: null, mailmap_email: null });
    expect(stageRow(result.runId).error).toBeNull();
  });

  it('raw_author keeps what the commit says: git log still passes --no-mailmap', () => {
    open(makeRepo({ mailmap: MAILMAP }));
    expect(gitLogArgs(repo.headSha)).toContain('--no-mailmap');
    expect(gitLogArgs(repo.headSha, ['a'.repeat(40)])).toContain('--no-mailmap');
    const calls = [];
    run(recordingDeps(calls));
    expect(calls.find((c) => c.args[0] === 'log').args).toContain('--no-mailmap');
    expect(calls.some((c) => c.args[0] === 'check-mailmap')).toBe(true);
    const authors = db.prepare('SELECT name, email FROM raw_author ORDER BY email').all();
    expect(authors).toEqual([ANN_OLD, ANN_WORK, ANN_HOME, BOB]);
  });

  it('uses only read-only git commands', () => {
    open(makeRepo({ mailmap: MAILMAP }));
    const calls = [];
    run(recordingDeps(calls));
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(READ_ONLY_SUBCOMMANDS.has(c.args[0])).toBe(true);
    expect(READ_ONLY_SUBCOMMANDS.has('check-mailmap')).toBe(true);
  });

  it('runs on an incremental run that reads no new commit and updates all rows', () => {
    open(makeRepo({ mailmap: MAILMAP }));
    run();
    expect(mailmapOf(ANN_HOME).mailmap_name).toBe('Ann Lee');

    // .mailmap changes in the working tree; no commit is added.
    fs.writeFileSync(path.join(repo.dir, '.mailmap'), 'Bob B. <bob@corp.com> <bob@example.com>\n');
    const calls = [];
    const second = run(recordingDeps(calls));
    expect(second.status).toBe('done');
    expect(stageRow(second.runId).status).toBe('done');
    // Nothing new was read from git log ...
    expect(calls.filter((c) => c.args[0] === 'check-mailmap')).toHaveLength(1);
    // ... yet every row reflects the new .mailmap.
    expect(mailmapOf(BOB)).toEqual({ mailmap_name: 'Bob B.', mailmap_email: 'bob@corp.com' });
    expect(mailmapOf(ANN_HOME)).toEqual({ mailmap_name: null, mailmap_email: null });
    expect(mailmapOf(ANN_OLD)).toEqual({ mailmap_name: null, mailmap_email: null });
  });

  it('a repository without .mailmap leaves every row NULL and adds no warning', () => {
    open(makeRepo());
    const calls = [];
    const result = run(recordingDeps(calls));
    expect(result.status).toBe('done');
    // check-mailmap still ran (it simply maps everyone to themselves).
    expect(calls.filter((c) => c.args[0] === 'check-mailmap')).toHaveLength(1);
    const rows = db.prepare('SELECT mailmap_name, mailmap_email FROM raw_author').all();
    expect(rows.length).toBe(4);
    for (const r of rows) expect(r).toEqual({ mailmap_name: null, mailmap_email: null });
    const row = stageRow(result.runId);
    expect(row.status).toBe('done');
    expect(row.error).toBeNull();
  });

  it('if git check-mailmap fails, the stage succeeds, the columns keep their values and the warning says why', () => {
    open(makeRepo({ mailmap: MAILMAP }));
    run();
    const before = db.prepare('SELECT id, mailmap_name, mailmap_email FROM raw_author ORDER BY id').all();
    expect(before.some((r) => r.mailmap_name === 'Ann Lee')).toBe(true);

    fs.writeFileSync(path.join(repo.dir, '.mailmap'), '');
    const failing = {
      runGitSync: (args, opts) => {
        if (args[0] === 'check-mailmap') {
          throw new GitError(`git ${args.join(' ')} exited with code 129: error: unknown option 'stdin'`, {
            code: 'EXIT',
            args,
            exitCode: 129,
            stderr: "error: unknown option 'stdin'",
          });
        }
        return runGitSync(args, opts);
      },
    };
    const result = run(failing);
    expect(result.status).toBe('done');
    const row = stageRow(result.runId);
    expect(row.status).toBe('done');
    expect(row.error).toMatch(/mailmap/i);
    expect(row.error).toContain("unknown option 'stdin'");
    expect(db.prepare('SELECT id, mailmap_name, mailmap_email FROM raw_author ORDER BY id').all()).toEqual(before);
  });
});
