// Extract blame stage (OWNHI-001, FR-024, NFR-009): `git blame --porcelain`
// per text file at HEAD → raw_blame_range. These tests drive the stage with an
// injected blame runner (no git), plus the concurrency helpers on their own.
// tests/integration/blame.test.js blames a real fixture repository.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import os from 'node:os';
import { makeTempDb, seedCommit } from '../main/queries/seedInsightDb.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { recordExtractVersion } from '../../../src/worker/extractVersion.js';
import {
  extractBlameStage,
  runExtractBlame,
  blameArgs,
} from '../../../src/worker/stages/extractBlame.js';
import {
  BLAME_CONCURRENCY,
  MAX_BLAME_CONCURRENCY,
  defaultBlameConcurrency,
  mapWithConcurrency,
} from '../../../src/worker/history/blamePool.js';

const HEAD = 'f'.repeat(40);
const C1 = '1'.repeat(40);
const C2 = '2'.repeat(40);
const MISSING = '9'.repeat(40);

const SHA = {
  a: 'a1'.repeat(20),
  b: 'b1'.repeat(20),
  bin: 'c1'.repeat(20),
  gen: 'd1'.repeat(20),
  empty: 'e1'.repeat(20),
};

/** Porcelain output with one header + content line per entry: [sha, finalLine]. */
const porcelain = (entries) =>
  entries.map(([sha, line]) => `${sha} ${line} ${line} 1\nauthor X\nfilename f\n\tline ${line}`).join('\n') + '\n';

const OUTPUTS = {
  'src/a.js': porcelain([[C1, 1], [C1, 2], [C2, 3]]),
  'src/b.js': porcelain([[C2, 1]]),
};

/** Fake blame runner: answers from `outputs`, failing paths listed in `fail`. */
function fakeRunner({ outputs = OUTPUTS, fail = new Set() } = {}) {
  const calls = [];
  const runBlames = (jobs, opts) => {
    calls.push({ jobs: jobs.map((j) => j.path), opts });
    for (const job of jobs) {
      if (fail.has(job.path)) opts.onResult({ job, error: new Error(`fatal: cannot blame ${job.path}`) });
      else opts.onResult({ job, stdout: outputs[job.path] ?? '' });
    }
    return { maxInFlight: Math.min(jobs.length, opts.concurrency) };
  };
  return { runBlames, calls };
}

describe('extract_blame stage', () => {
  let t;
  let runId;

  const seedCommits = (shas) => {
    const author = Number(t.db.prepare("INSERT INTO raw_author (name, email) VALUES ('X', 'x@example.com')").run().lastInsertRowid);
    const ins = t.db.prepare(
      "INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject) VALUES (?, ?, ?, 1, 1, '', 's')",
    );
    for (const s of shas) ins.run(s, author, author);
  };

  beforeEach(() => {
    t = makeTempDb();
    ({ runId } = seedCommit(t.db, {
      commitSha: HEAD,
      files: [
        { path: 'src/a.js', lines: 3, sha: SHA.a },
        { path: 'src/b.js', lines: 1, sha: SHA.b },
        { path: 'img/logo.png', binary: true, sha: SHA.bin },
        { path: 'vendor/lib.min.js', lines: 1, generated: true, sha: SHA.gen },
        { path: 'empty.txt', lines: 0, content: '', sha: SHA.empty },
      ],
      stages: { extract_history: { status: 'done' } },
    }));
    seedCommits([HEAD, C1, C2]);
  });
  afterEach(() => t.cleanup());

  const ctx = (extra = {}) => ({ db: t.db, runId, repoPath: t.repoPath, commitSha: HEAD, progress: () => {}, ...extra });
  const ranges = () =>
    t.db.prepare('SELECT blob_sha, path, start_line, line_count, commit_sha FROM raw_blame_range ORDER BY path, start_line').all();

  it('is registered after extract_history and before transform, and owns its transactions', () => {
    const ids = STAGES.map((s) => s.id);
    expect(ids.indexOf('extract_blame')).toBe(ids.indexOf('extract_history') + 1);
    expect(ids.indexOf('transform')).toBe(ids.indexOf('extract_blame') + 1);
    expect(STAGES.find((s) => s.id === 'extract_blame')).toBe(extractBlameStage);
    expect(extractBlameStage.ownsTransactions).toBe(true);
    expect(typeof extractBlameStage.run).toBe('function');
  });

  it('builds a `git blame --porcelain` argument array for the analysed commit and path', () => {
    expect(blameArgs(HEAD, '-odd name.js')).toEqual(['blame', '--porcelain', HEAD, '--', '-odd name.js']);
  });

  it('writes merged ranges keyed by blob, path and start line', () => {
    const fake = fakeRunner();
    const result = runExtractBlame(ctx(), { runBlames: fake.runBlames });
    expect(result).toMatchObject({ rowsWritten: 3 });
    expect(ranges()).toEqual([
      { blob_sha: SHA.a, path: 'src/a.js', start_line: 1, line_count: 2, commit_sha: C1 },
      { blob_sha: SHA.a, path: 'src/a.js', start_line: 3, line_count: 1, commit_sha: C2 },
      { blob_sha: SHA.b, path: 'src/b.js', start_line: 1, line_count: 1, commit_sha: C2 },
    ]);
  });

  it('skips binary, generated/vendored and empty files', () => {
    const fake = fakeRunner();
    runExtractBlame(ctx(), { runBlames: fake.runBlames });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].jobs.sort()).toEqual(['src/a.js', 'src/b.js']);
  });

  it('passes the commit, repo and a bounded concurrency to the runner', () => {
    const fake = fakeRunner();
    runExtractBlame(ctx(), { runBlames: fake.runBlames, concurrency: 3 });
    expect(fake.calls[0].opts).toMatchObject({ repoPath: t.repoPath, commitSha: HEAD, concurrency: 3 });
    expect(fake.calls[0].opts.timeoutMs).toBeGreaterThan(0);
  });

  it('defaults to BLAME_CONCURRENCY', () => {
    const fake = fakeRunner();
    runExtractBlame(ctx(), { runBlames: fake.runBlames });
    expect(fake.calls[0].opts.concurrency).toBe(BLAME_CONCURRENCY);
  });

  it('re-running for unchanged blobs does not duplicate rows or re-blame them', () => {
    runExtractBlame(ctx(), { runBlames: fakeRunner().runBlames });
    const before = ranges();
    const again = fakeRunner();
    const result = runExtractBlame(ctx(), { runBlames: again.runBlames });
    expect(ranges()).toEqual(before);
    expect(again.calls.flatMap((c) => c.jobs)).toEqual([]);
    expect(result).toMatchObject({ rowsWritten: 0 });
  });

  it('reports files done / total through ctx.progress', () => {
    const events = [];
    runExtractBlame(ctx({ progress: (p) => events.push(p) }), { runBlames: fakeRunner().runBlames });
    const last = events.at(-1);
    expect(last).toMatchObject({ done: 2, total: 2, unit: 'files' });
    expect(events.every((e) => e.unit === 'files' && e.total === 2)).toBe(true);
    expect(events.some((e) => e.done === 1)).toBe(true);
  });

  it('records a failing file as a warning and still blames the others', () => {
    const fake = fakeRunner({ fail: new Set(['src/a.js']) });
    const result = runExtractBlame(ctx(), { runBlames: fake.runBlames });
    expect(result.rowsWritten).toBe(1);
    expect(result.warning).toMatch(/1 file/);
    expect(result.warning).toContain('src/a.js');
    expect(ranges().map((r) => r.path)).toEqual(['src/b.js']);
  });

  it('drops ranges whose commit is not in raw_commit without a foreign-key failure, and counts them', () => {
    const outputs = { ...OUTPUTS, 'src/b.js': porcelain([[MISSING, 1]]) };
    const result = runExtractBlame(ctx(), { runBlames: fakeRunner({ outputs }).runBlames });
    expect(ranges().map((r) => r.commit_sha)).toEqual([C1, C2]);
    expect(result.warning).toMatch(/not in the extracted history/);
  });

  it('a malformed blame output is a per-file failure, not a stage failure', () => {
    const outputs = { ...OUTPUTS, 'src/b.js': '\tno header\n' };
    const result = runExtractBlame(ctx(), { runBlames: fakeRunner({ outputs }).runBlames });
    expect(result.rowsWritten).toBe(2);
    expect(result.warning).toContain('src/b.js');
  });

  it('skips with a recorded reason when extract_history did not produce history', () => {
    t.db.prepare("UPDATE pipeline_stage SET status = 'skipped', error = 'History unavailable: shallow clone' WHERE run_id = ? AND stage = 'extract_history'").run(runId);
    const fake = fakeRunner();
    const result = runExtractBlame(ctx(), { runBlames: fake.runBlames });
    expect(result.skipped).toMatch(/history/i);
    expect(result.skipped).toContain('shallow clone');
    expect(fake.calls).toEqual([]);
    expect(ranges()).toEqual([]);
  });

  it('through the runner: a skip is recorded with its reason and a warning is stored on a done stage', () => {
    const fake = fakeRunner({ fail: new Set(['src/a.js']) });
    const stage = { ...extractBlameStage, run: (c) => runExtractBlame(c, { runBlames: fake.runBlames }) };
    const posted = [];
    // The seeded rows count as analysed with the current extractors; otherwise the
    // runner empties the database before the run (epic 17 FR-105).
    recordExtractVersion(t.db);
    const res = runPipeline({
      db: t.db,
      stages: [{ id: 'extract_history', label: 'Extract history', run: () => 0 }, stage],
      post: (m) => posted.push(m),
      startRun: { repoPath: t.repoPath, repoId: 'r', headSha: HEAD },
    });
    expect(res.status).toBe('done');
    const row = t.db.prepare("SELECT status, rows_written, error FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_blame'").get(res.runId);
    expect(row.status).toBe('done');
    expect(row.rows_written).toBe(1);
    expect(row.error).toContain('src/a.js');
    const completed = posted.find((m) => m.type === WORKER_MSG.STAGE_COMPLETED && m.stage === 'extract_blame');
    expect(completed.warning).toContain('src/a.js');
    expect(posted.some((m) => m.type === WORKER_MSG.STAGE_PROGRESS && m.stage === 'extract_blame' && m.unit === 'files')).toBe(true);

    const skipRun = runPipeline({
      db: t.db,
      stages: [{ id: 'extract_history', label: 'Extract history', run: () => ({ skipped: 'History unavailable: shallow' }) }, stage],
      startRun: { repoPath: t.repoPath, repoId: 'r', headSha: HEAD },
    });
    expect(skipRun.status).toBe('done');
    const skipRow = t.db.prepare("SELECT status, error FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_blame'").get(skipRun.runId);
    expect(skipRow.status).toBe('skipped');
    expect(skipRow.error).toMatch(/history/i);
  });
});

describe('blame concurrency', () => {
  it('defaults N from the CPU count, capped, and at least 1', () => {
    expect(MAX_BLAME_CONCURRENCY).toBeGreaterThanOrEqual(1);
    expect(BLAME_CONCURRENCY).toBeGreaterThanOrEqual(1);
    expect(BLAME_CONCURRENCY).toBeLessThanOrEqual(MAX_BLAME_CONCURRENCY);
    expect(defaultBlameConcurrency(1)).toBe(1);
    expect(defaultBlameConcurrency(4)).toBe(3);
    expect(defaultBlameConcurrency(128)).toBe(MAX_BLAME_CONCURRENCY);
    const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
    expect(BLAME_CONCURRENCY).toBe(defaultBlameConcurrency(cpus));
  });

  it('mapWithConcurrency never runs more than the limit at once and visits every item', async () => {
    let active = 0;
    let peak = 0;
    const seen = [];
    const stats = await mapWithConcurrency([...Array(20).keys()], 3, async (i) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1 + (i % 4)));
      seen.push(i);
      active--;
    });
    expect(peak).toBe(3);
    expect(stats.maxInFlight).toBe(3);
    expect(seen.sort((a, b) => a - b)).toEqual([...Array(20).keys()]);
  });

  it('mapWithConcurrency keeps going when an item rejects', async () => {
    const done = [];
    await mapWithConcurrency([1, 2, 3], 2, async (i) => {
      if (i === 2) throw new Error('boom');
      done.push(i);
    }).catch(() => {});
    expect(done.sort()).toEqual([1, 3]);
  });
});
