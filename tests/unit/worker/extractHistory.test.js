// Extract history stage (FR-018, FR-023, NFR-008): `git log --raw --numstat -M`
// over HEAD's history → raw_author, raw_commit, raw_commit_file, streamed and
// written in batched transactions. Runs through the real stage runner against
// a small fixture git repository built in a temp dir, and against a shallow
// clone of it (which must skip the stage, not fail the run).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { GitError, READ_ONLY_SUBCOMMANDS, runGitSync, runGitSyncToFile } from '../../../src/shared/git/gitRunner.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { extractHistoryStage, runExtractHistory } from '../../../src/worker/stages/extractHistory.js';

// --- fixture repository --------------------------------------------------------

const ANN = { name: 'Ann Author', email: 'ann@example.com' };
const BOB = { name: 'Bob Builder', email: 'bob@example.com' };
const CID = { name: 'Cid Committer', email: 'cid@example.com' };

const BINARY_V1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02]);
const BINARY_V2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x03, 0x04, 0x05]);

function git(dir, args, { author = ANN, committer = author, time = 1_700_000_000 } = {}) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: committer.name,
      GIT_COMMITTER_EMAIL: committer.email,
      GIT_COMMITTER_DATE: `${time + 30} +0000`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const write = (dir, rel, content) => {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

/**
 * History (oldest first):
 *   c1 Ann:            add src/a/x.js (2 lines), assets/logo.png (binary), README.md; multi-line body
 *   c2 Bob, by Cid:    rename src/a/x.js → src/b/x.js (+1 line), change logo.png
 *   c3 Ann (feature):  edit README.md
 *   c4 Ann (main):     delete assets/logo.png
 *   c5 Ann:            merge feature (two parents)
 */
function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-history-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);

  write(dir, 'src/a/x.js', 'const a = 1;\nexport default a;\n');
  write(dir, 'assets/logo.png', BINARY_V1);
  write(dir, 'README.md', '# Fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Initial import', '-m', 'Body line one\nbody line two\n\nSecond paragraph.'], { time: 1_700_000_000 });
  const c1 = git(dir, ['rev-parse', 'HEAD']);

  fs.mkdirSync(path.join(dir, 'src/b'), { recursive: true });
  git(dir, ['mv', 'src/a/x.js', 'src/b/x.js']);
  write(dir, 'src/b/x.js', 'const a = 1;\nexport default a;\nexport const b = 2;\n');
  write(dir, 'assets/logo.png', BINARY_V2);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Move x into b'], { author: BOB, committer: CID, time: 1_700_001_000 });
  const c2 = git(dir, ['rev-parse', 'HEAD']);

  git(dir, ['checkout', '-q', '-b', 'feature']);
  write(dir, 'README.md', '# Fixture\n\nMore words.\n');
  git(dir, ['commit', '-q', '-am', 'Document the fixture'], { time: 1_700_002_000 });
  const c3 = git(dir, ['rev-parse', 'HEAD']);

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['rm', '-q', 'assets/logo.png']);
  git(dir, ['commit', '-q', '-m', 'Drop the logo'], { time: 1_700_003_000 });
  const c4 = git(dir, ['rev-parse', 'HEAD']);

  git(dir, ['merge', '-q', '--no-ff', '-m', "Merge branch 'feature'", 'feature'], { time: 1_700_004_000 });
  const c5 = git(dir, ['rev-parse', 'HEAD']);

  return { dir, headSha: c5, shas: { c1, c2, c3, c4, c5 } };
}

function makeShallowClone(sourceDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-shallow-'));
  // file:// URL so git honours --depth for a local clone.
  execFileSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(sourceDir).href, dir], { stdio: 'ignore' });
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  return { dir, headSha };
}

// --- tests --------------------------------------------------------------------

describe('extractHistory · registry', () => {
  it('is registered as extract_history, right after extract_files, with an implementation', () => {
    const ids = STAGES.map((s) => s.id);
    expect(ids.indexOf('extract_history')).toBe(ids.indexOf('extract_files') + 1);
    const registered = STAGES.find((s) => s.id === 'extract_history');
    expect(registered).toBe(extractHistoryStage);
    expect(registered.label).toBe('Extract history');
    expect(typeof registered.run).toBe('function');
    // The stage commits in batches itself rather than in one runner transaction.
    expect(registered.ownsTransactions).toBe(true);
  });
});

describe('extractHistory · stage on a fixture repository', () => {
  let fixture;
  let userDataPath;
  let db;
  let events;
  const post = (e) => events.push(e);

  beforeAll(() => {
    fixture = makeFixtureRepo();
  });
  afterAll(() => {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    events = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const startRun = () => ({ repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' });
  const run = (stages = [extractHistoryStage]) => runPipeline({ db, stages, post, startRun: startRun() });
  const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const commit = (sha) => db.prepare('SELECT * FROM raw_commit WHERE sha = ?').get(sha);
  const author = (id) => db.prepare('SELECT name, email FROM raw_author WHERE id = ?').get(id);
  const files = (sha) =>
    db
      .prepare('SELECT path, old_path, change_type, lines_added, lines_deleted FROM raw_commit_file WHERE commit_sha = ? ORDER BY path')
      .all(sha);

  it('records a done pipeline_stage row for extract_history with rows_written', () => {
    const result = run();
    expect(result.status).toBe('done');
    const row = db.prepare("SELECT * FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_history'").get(result.runId);
    expect(row.status).toBe('done');
    expect(row.error).toBeNull();
    expect(row.rows_written).toBe(count('raw_author') + count('raw_commit') + count('raw_commit_file'));
    expect(row.rows_written).toBeGreaterThan(0);
  });

  it('writes every commit in HEAD history with sha, authors, times, parents, subject and body', () => {
    run();
    const { c1, c2, c3, c4, c5 } = fixture.shas;
    expect(count('raw_commit')).toBe(5);

    const root = commit(c1);
    expect(root.parent_shas).toBe('');
    expect(root.authored_at).toBe(1_700_000_000);
    expect(root.committed_at).toBe(1_700_000_030);
    expect(root.subject).toBe('Initial import');
    expect(root.body).toBe('Body line one\nbody line two\n\nSecond paragraph.');
    expect(author(root.author_id)).toEqual(ANN);

    const moved = commit(c2);
    expect(moved.parent_shas).toBe(c1);
    expect(author(moved.author_id)).toEqual(BOB);
    expect(author(moved.committer_id)).toEqual(CID);
    expect(moved.body).toBeNull();

    const merge = commit(c5);
    expect(merge.parent_shas).toBe(`${c4} ${c3}`);
    expect(merge.subject).toBe("Merge branch 'feature'");
  });

  it('fills raw_author with unique (name, email) pairs for authors and committers', () => {
    run();
    const authors = db.prepare('SELECT name, email FROM raw_author ORDER BY name').all();
    expect(authors).toEqual([ANN, BOB, CID]);
  });

  it('writes one raw_commit_file row per file per commit with change type, old path and line counts', () => {
    run();
    const { c1, c2, c3, c4, c5 } = fixture.shas;
    expect(files(c1)).toEqual([
      { path: 'README.md', old_path: null, change_type: 'A', lines_added: 1, lines_deleted: 0 },
      { path: 'assets/logo.png', old_path: null, change_type: 'A', lines_added: null, lines_deleted: null },
      { path: 'src/a/x.js', old_path: null, change_type: 'A', lines_added: 2, lines_deleted: 0 },
    ]);
    expect(files(c2)).toEqual([
      { path: 'assets/logo.png', old_path: null, change_type: 'M', lines_added: null, lines_deleted: null },
      { path: 'src/b/x.js', old_path: 'src/a/x.js', change_type: 'R', lines_added: 1, lines_deleted: 0 },
    ]);
    expect(files(c3)).toEqual([{ path: 'README.md', old_path: null, change_type: 'M', lines_added: 2, lines_deleted: 0 }]);
    expect(files(c4)).toEqual([
      { path: 'assets/logo.png', old_path: null, change_type: 'D', lines_added: null, lines_deleted: null },
    ]);
    expect(files(c5)).toEqual([]);
  });

  it('does not create duplicate rows when re-run on an unchanged repo', () => {
    const first = run();
    const before = { a: count('raw_author'), c: count('raw_commit'), f: count('raw_commit_file') };
    const second = run();
    expect({ a: count('raw_author'), c: count('raw_commit'), f: count('raw_commit_file') }).toEqual(before);
    const rows = (runId) =>
      db.prepare("SELECT rows_written FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_history'").get(runId).rows_written;
    expect(rows(first.runId)).toBeGreaterThan(0);
    // Incremental (TREND-002): every commit is already known, so nothing is re-read.
    expect(rows(second.runId)).toBe(0);
  });

  it('inserts in batched transactions owned by the stage', () => {
    const spy = vi.spyOn(db, 'transaction');
    const ctx = { db, repoPath: fixture.dir, commitSha: fixture.headSha, progress: () => {} };
    const result = runExtractHistory(ctx, { batchSize: 2 });
    expect(result.rowsWritten).toBeGreaterThan(0);
    // 5 commits in batches of 2 → 3 transactions.
    expect(spy).toHaveBeenCalledTimes(3);
    expect(count('raw_commit')).toBe(5);
  });

  it('reports progress in commits through the stage progress events', () => {
    run();
    const progress = events.filter((e) => e.type === WORKER_MSG.STAGE_PROGRESS && e.stage === 'extract_history');
    expect(progress.length).toBeGreaterThan(0);
    for (const p of progress) expect(p.unit).toBe('commits');
    const last = progress.at(-1);
    expect(last.done).toBe(5);
    expect(last.total).toBe(5);
  });

  it('runs git log over the analysed commit with --numstat and -M through the safe runner, read-only only', () => {
    const calls = [];
    const deps = {
      runGitSync: (args, opts) => (calls.push(args), runGitSync(args, opts)),
      runGitSyncToFile: (args, opts) => (calls.push(args), runGitSyncToFile(args, opts)),
    };
    const ctx = { db, repoPath: fixture.dir, commitSha: fixture.headSha, progress: () => {} };
    runExtractHistory(ctx, deps);

    const log = calls.find((a) => a[0] === 'log');
    expect(log).toBeDefined();
    expect(log).toContain('--numstat');
    expect(log).toContain('-M');
    expect(log).toContain(fixture.headSha);
    expect(calls.some((a) => a[0] === 'rev-parse' && a.includes('--is-shallow-repository'))).toBe(true);
    for (const a of calls) expect(READ_ONLY_SUBCOMMANDS.has(a[0])).toBe(true);
  });

  it('parses correctly when the output is read back in tiny chunks (streamed, not buffered whole)', () => {
    const ctx = { db, repoPath: fixture.dir, commitSha: fixture.headSha, progress: () => {} };
    runExtractHistory(ctx, { chunkBytes: 7 });
    expect(count('raw_commit')).toBe(5);
    expect(files(fixture.shas.c2).find((f) => f.change_type === 'R').old_path).toBe('src/a/x.js');
  });

  it('leaves raw_snapshot.history_since NULL (full history)', () => {
    run();
    expect(db.prepare('SELECT history_since FROM raw_snapshot WHERE commit_sha = ?').get(fixture.headSha).history_since).toBeNull();
  });

  it('a failing git log skips the stage with a readable reason and the run continues', () => {
    const failing = {
      ...extractHistoryStage,
      run: (ctx) =>
        runExtractHistory(ctx, {
          runGitSyncToFile: (args) => {
            throw new GitError(`git ${args.join(' ')} exited with code 128: fatal: bad object`, { code: 'EXIT', args, exitCode: 128 });
          },
        }),
    };
    let laterRan = false;
    const later = { id: 'transform', label: 'Transform', run: () => ((laterRan = true), 0) };
    const result = run([failing, later]);

    expect(result.status).toBe('done');
    expect(laterRan).toBe(true);
    const row = db.prepare("SELECT * FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_history'").get(result.runId);
    expect(row.status).toBe('skipped');
    expect(row.error).toMatch(/history/i);
    expect(row.error).toContain('bad object');
    expect(events.find((e) => e.type === WORKER_MSG.STAGE_SKIPPED && e.stage === 'extract_history').reason).toBe(row.error);
    expect(count('raw_commit')).toBe(0);
  });
});

describe('extractHistory · shallow clone', () => {
  let source;
  let shallow;
  let userDataPath;
  let db;
  let events;

  beforeAll(() => {
    source = makeFixtureRepo();
    shallow = makeShallowClone(source.dir);
  });
  afterAll(() => {
    fs.rmSync(source.dir, { recursive: true, force: true });
    fs.rmSync(shallow.dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(shallow.dir, { userDataPath });
    events = [];
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('the fixture clone really is shallow', () => {
    expect(execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: shallow.dir, encoding: 'utf8' }).trim()).toBe('true');
  });

  it('marks extract_history skipped with a human-readable reason; the run does not fail', () => {
    let laterRan = false;
    const later = { id: 'transform', label: 'Transform', run: () => ((laterRan = true), 0) };
    const result = runPipeline({
      db,
      stages: [extractHistoryStage, later],
      post: (e) => events.push(e),
      startRun: { repoPath: shallow.dir, repoId: repoId(shallow.dir), headSha: shallow.headSha, branch: 'main' },
    });

    expect(result.status).toBe('done');
    expect(laterRan).toBe(true);
    const row = db.prepare("SELECT * FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_history'").get(result.runId);
    expect(row.status).toBe('skipped');
    expect(row.error).toMatch(/shallow/i);
    expect(row.error.length).toBeGreaterThan(20);
    expect(result.stages.find((s) => s.stage === 'extract_history').status).toBe('skipped');
    const skipped = events.find((e) => e.type === WORKER_MSG.STAGE_SKIPPED && e.stage === 'extract_history');
    expect(skipped.reason).toBe(row.error);
    expect(db.prepare('SELECT count(*) AS n FROM raw_commit').get().n).toBe(0);
    expect(db.prepare('SELECT history_since FROM raw_snapshot WHERE commit_sha = ?').get(shallow.headSha).history_since).toBeNull();
  });
});
