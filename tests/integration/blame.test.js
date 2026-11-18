// Extract blame on a real fixture repository (OWNHI-001, FR-024, NFR-009):
// extract_files → extract_history → extract_blame through the stage runner,
// with real `git blame --porcelain` processes started by the worker-thread
// pool through the safe git runner.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { openInsightDb, repoId } from '../../src/shared/db/insightDb.js';
import { runPipeline } from '../../src/worker/stageRunner.js';
import { ensureGrammarsLoaded } from '../../src/worker/parse/grammarLoader.js';
import { extractFilesStage } from '../../src/worker/stages/extractFiles.js';
import { extractHistoryStage } from '../../src/worker/stages/extractHistory.js';
import { extractBlameStage, runExtractBlame } from '../../src/worker/stages/extractBlame.js';
import { runBlamesSync } from '../../src/worker/history/blamePool.js';

const T0 = 1_700_000_000;
const ANN = { name: 'Ann Author', email: 'ann@example.com' };
const BOB = { name: 'Bob Builder', email: 'bob@example.com' };

function git(dir, args, { who = ANN, time = T0 } = {}) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
      GIT_COMMITTER_DATE: `${time} +0000`,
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
 * c1 Ann: src/app.js (4 lines), README.md, logo.png (binary), dist/bundle.min.js (generated)
 * c2 Bob: rewrites line 3 of src/app.js, adds src/util.js
 * plus five small files so the pool has more jobs than its concurrency.
 */
function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-blame-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  write(dir, 'src/app.js', 'const a = 1;\nconst b = 2;\nconst c = 3;\nexport { a, b, c };\n');
  write(dir, 'README.md', '# Fixture\n');
  write(dir, 'logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01]));
  write(dir, 'dist/bundle.min.js', 'var x=1;\n');
  for (let i = 0; i < 5; i++) write(dir, `docs/n${i}.txt`, `note ${i}\n`);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Initial'], { time: T0 });
  const c1 = git(dir, ['rev-parse', 'HEAD']);
  write(dir, 'src/app.js', 'const a = 1;\nconst b = 2;\nconst c = 30;\nexport { a, b, c };\n');
  write(dir, 'src/util.js', 'export const u = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Tweak'], { who: BOB, time: T0 + 1000 });
  const c2 = git(dir, ['rev-parse', 'HEAD']);
  return { dir, c1, c2, headSha: c2 };
}

describe('extract_blame · fixture repository', () => {
  let fx;
  let userDataPath;
  let db;
  let result;

  beforeAll(async () => {
    await ensureGrammarsLoaded();
    fx = makeFixtureRepo();
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fx.dir, { userDataPath });
    result = runPipeline({
      db,
      stages: [extractFilesStage, extractHistoryStage, extractBlameStage],
      startRun: { repoPath: fx.dir, repoId: repoId(fx.dir), headSha: fx.headSha, branch: 'main' },
    });
  });
  afterAll(() => {
    if (db?.open) db.close();
    for (const d of [fx?.dir, userDataPath]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  const rangesFor = (p) =>
    db.prepare('SELECT start_line, line_count, commit_sha FROM raw_blame_range WHERE path = ? ORDER BY start_line').all(p);

  it('runs every stage to done', () => {
    expect(result.status).toBe('done');
    expect(result.stages.map((s) => [s.stage, s.status])).toEqual([
      ['extract_files', 'done'],
      ['extract_history', 'done'],
      ['extract_blame', 'done'],
    ]);
    const row = db.prepare("SELECT error FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_blame'").get(result.runId);
    expect(row.error).toBeNull();
  });

  it('blames each text file at HEAD into contiguous ranges', () => {
    expect(rangesFor('src/app.js')).toEqual([
      { start_line: 1, line_count: 2, commit_sha: fx.c1 },
      { start_line: 3, line_count: 1, commit_sha: fx.c2 },
      { start_line: 4, line_count: 1, commit_sha: fx.c1 },
    ]);
    expect(rangesFor('src/util.js')).toEqual([{ start_line: 1, line_count: 1, commit_sha: fx.c2 }]);
    expect(rangesFor('README.md')).toEqual([{ start_line: 1, line_count: 1, commit_sha: fx.c1 }]);
    // Ranges are keyed by the blob at HEAD.
    const blob = db.prepare('SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').get(fx.headSha, 'src/app.js').blob_sha;
    const blobs = db.prepare("SELECT DISTINCT blob_sha FROM raw_blame_range WHERE path = 'src/app.js'").all();
    expect(blobs).toEqual([{ blob_sha: blob }]);
  });

  it('skips the binary and the generated file', () => {
    expect(rangesFor('logo.png')).toEqual([]);
    expect(rangesFor('dist/bundle.min.js')).toEqual([]);
  });

  it('re-running the pipeline does not duplicate rows', () => {
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM raw_blame_range').get().n;
    const before = count();
    expect(before).toBe(3 + 1 + 1 + 5);
    const again = runPipeline({
      db,
      stages: [extractFilesStage, extractHistoryStage, extractBlameStage],
      startRun: { repoPath: fx.dir, repoId: repoId(fx.dir), headSha: fx.headSha, branch: 'main' },
    });
    expect(again.status).toBe('done');
    expect(count()).toBe(before);
  });

  it('never runs more than the configured number of git blame processes at once', () => {
    db.prepare('DELETE FROM raw_blame_range').run();
    let stats;
    const res = runExtractBlame(
      { db, runId: result.runId, repoPath: fx.dir, commitSha: fx.headSha },
      {
        concurrency: 2,
        runBlames: (jobs, opts) => {
          stats = runBlamesSync(jobs, opts);
          return stats;
        },
      },
    );
    expect(res.rowsWritten).toBe(10);
    expect(stats.maxInFlight).toBeGreaterThanOrEqual(1);
    expect(stats.maxInFlight).toBeLessThanOrEqual(2);
  });

  it('a failing blame is recorded per file and the others still complete', () => {
    const results = [];
    const jobs = [{ path: 'src/app.js' }, { path: 'no/such/file.js' }];
    runBlamesSync(jobs, { repoPath: fx.dir, commitSha: fx.headSha, concurrency: 2, onResult: (r) => results.push(r) });
    const byPath = Object.fromEntries(results.map((r) => [r.job.path, r]));
    expect(String(byPath['src/app.js'].stdout)).toContain(fx.c1);
    expect(byPath['no/such/file.js'].error).toBeInstanceOf(Error);
    expect(byPath['no/such/file.js'].error.message).toMatch(/no such path|fatal/i);
  });
});

describe('extract_blame · shallow clone', () => {
  let src;
  let shallowDir;
  let userDataPath;
  let db;

  beforeAll(async () => {
    await ensureGrammarsLoaded();
    src = makeFixtureRepo();
    shallowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-blame-shallow-'));
    execFileSync('git', ['clone', '-q', '--depth', '1', '--no-local', pathToFileURL(src.dir).href, shallowDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(shallowDir, { userDataPath });
  });
  afterAll(() => {
    if (db?.open) db.close();
    for (const d of [src?.dir, shallowDir, userDataPath]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('skips extract_blame with a recorded reason instead of failing', () => {
    const headSha = git(shallowDir, ['rev-parse', 'HEAD']);
    const result = runPipeline({
      db,
      stages: [extractFilesStage, extractHistoryStage, extractBlameStage],
      startRun: { repoPath: shallowDir, repoId: repoId(shallowDir), headSha },
    });
    expect(result.status).toBe('done');
    expect(result.stages.map((s) => [s.stage, s.status])).toEqual([
      ['extract_files', 'done'],
      ['extract_history', 'skipped'],
      ['extract_blame', 'skipped'],
    ]);
    const row = db.prepare("SELECT error FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_blame'").get(result.runId);
    expect(row.error).toMatch(/history unavailable/i);
    expect(db.prepare('SELECT COUNT(*) AS n FROM raw_blame_range').get().n).toBe(0);
  });
});
