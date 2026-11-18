// The Transform stage's ownership columns (OWNHI-002, FR-025): metric_ownership
// per (commit, path, author) from raw_blame_range joined to raw_commit, and
// metric_file author_count / bus_factor / top_owner_id / top_owner_share,
// NULL for files that were not blamed, idempotent on re-run.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage, runTransform } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, seedHistory, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 10 },
  { path: 'README.md', lines: 4 },
  { path: 'lib/failed.js', lines: 3 }, // blame failed: no raw_blame_range rows
  { path: 'empty.txt', content: '' }, // empty: Extract blame skips it
  { path: 'assets/logo.png', binary: true, bytes: 10 },
];

describe('transform stage · ownership', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const authorId = (name, email) => db.prepare('SELECT id FROM raw_author WHERE name = ? AND email = ?').get(name, email).id;
  let ann;
  let annWork;
  let bob;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    // H1 (Ann) adds old.js, README, failed.js; H2 (Bob) renames old.js → app.js;
    // H3 (Ann, a second email) edits README; HEAD (Ann) edits app.js.
    seedHistory(db, [
      {
        sha: H1,
        committedAt: 1000,
        author: 'Ann',
        email: 'ann@example.com',
        subject: 'add',
        files: [
          { path: 'src/old.js', changeType: 'A' },
          { path: 'README.md', changeType: 'A' },
          { path: 'lib/failed.js', changeType: 'A' },
          { path: 'empty.txt', changeType: 'A' },
        ],
      },
      {
        sha: H2,
        parents: [H1],
        committedAt: 2000,
        author: 'Bob',
        email: 'bob@example.com',
        subject: 'rename',
        files: [{ path: 'src/app.js', oldPath: 'src/old.js', changeType: 'R' }],
      },
      {
        sha: H3,
        parents: [H2],
        committedAt: 2500,
        author: 'Ann',
        email: 'ann@work.example',
        subject: 'docs',
        files: [{ path: 'README.md' }],
      },
      {
        sha: COMMIT_A,
        parents: [H3],
        committedAt: 3000,
        author: 'Ann',
        email: 'ann@example.com',
        subject: 'edit',
        files: [{ path: 'src/app.js' }],
      },
    ]);
    ann = authorId('Ann', 'ann@example.com');
    annWork = authorId('Ann', 'ann@work.example');
    bob = authorId('Bob', 'bob@example.com');

    const range = db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)');
    // src/app.js: 1-6 H1 (Ann), 7-8 H2 (Bob), 9-10 HEAD (Ann) → Ann 8, Bob 2.
    range.run(blob('src/app.js'), 'src/app.js', 1, 6, H1);
    range.run(blob('src/app.js'), 'src/app.js', 7, 2, H2);
    range.run(blob('src/app.js'), 'src/app.js', 9, 2, COMMIT_A);
    // README.md: 1-2 H1 (Ann), 3-4 H3 (Ann, other email) → two authors, 50% each.
    range.run(blob('README.md'), 'README.md', 1, 2, H1);
    range.run(blob('README.md'), 'README.md', 3, 2, H3);
  });

  afterEach(() => t.cleanup());

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' });
  const fakeHistoryStage = (result) => ({ id: 'extract_history', label: 'Extract history', run: () => result });
  const run = (historyResult = 0) =>
    runPipeline({ db, stages: [fakeHistoryStage(historyResult), transformStage], startRun: startRun() });
  const fileRow = (p) => db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, p);
  const ownership = (p) =>
    db
      .prepare('SELECT author_id, lines_owned, commit_count, share FROM metric_ownership WHERE commit_sha = ? AND path = ? ORDER BY lines_owned DESC, author_id')
      .all(COMMIT_A, p);

  it('writes metric_ownership per (commit, path, author) with lines_owned, commit_count (following renames) and share', () => {
    expect(run().status).toBe('done');
    expect(ownership('src/app.js')).toEqual([
      { author_id: ann, lines_owned: 8, commit_count: 2, share: 0.8 },
      { author_id: bob, lines_owned: 2, commit_count: 1, share: 0.2 },
    ]);
  });

  it('fills author_count, bus_factor, top_owner_id and top_owner_share for every blamed file', () => {
    run();
    expect(fileRow('src/app.js')).toMatchObject({ author_count: 2, bus_factor: 1, top_owner_id: ann, top_owner_share: 0.8 });
    expect(fileRow('README.md')).toMatchObject({ author_count: 2, bus_factor: 1, top_owner_id: Math.min(ann, annWork), top_owner_share: 0.5 });
  });

  it('uses raw_author as-is: the same name with a different email is a different author', () => {
    run();
    expect(ownership('README.md')).toEqual([
      { author_id: ann, lines_owned: 2, commit_count: 1, share: 0.5 },
      { author_id: annWork, lines_owned: 2, commit_count: 1, share: 0.5 },
    ]);
  });

  it('keeps ownership columns NULL (never 0) for files that were not blamed (failed or empty)', () => {
    run();
    for (const p of ['lib/failed.js', 'empty.txt']) {
      expect(fileRow(p), p).toMatchObject({ author_count: null, bus_factor: null, top_owner_id: null, top_owner_share: null });
      expect(ownership(p), p).toEqual([]);
    }
    expect(fileRow('assets/logo.png')).toBeUndefined();
  });

  it('keeps ownership NULL and writes no metric_ownership when history is unavailable, even with old blame rows', () => {
    run({ skipped: 'History unavailable: shallow clone' });
    for (const p of ['src/app.js', 'README.md']) {
      expect(fileRow(p), p).toMatchObject({ author_count: null, bus_factor: null, top_owner_id: null, top_owner_share: null });
    }
    expect(db.prepare('SELECT count(*) AS n FROM metric_ownership').get().n).toBe(0);
  });

  it('a history-unavailable re-run clears ownership left by an earlier full run', () => {
    run();
    expect(db.prepare('SELECT count(*) AS n FROM metric_ownership').get().n).toBe(4);
    run({ skipped: 'History unavailable' });
    expect(db.prepare('SELECT count(*) AS n FROM metric_ownership').get().n).toBe(0);
    expect(fileRow('src/app.js').bus_factor).toBeNull();
  });

  it('ignores blame rows of a different blob at the same path (an older version of the file)', () => {
    const oldBlob = fakeBlobSha('old-version');
    db.prepare("INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, is_binary, is_generated, parse_status) VALUES (?, NULL, 1, 1, 0, 0, 'skipped')").run(oldBlob);
    db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, 1, 3, ?)').run(oldBlob, 'lib/failed.js', H1);
    run();
    expect(fileRow('lib/failed.js').author_count).toBeNull();
    expect(ownership('lib/failed.js')).toEqual([]);
  });

  it('is idempotent on re-run', () => {
    run();
    const snapshot = () => ({
      files: db.prepare('SELECT * FROM metric_file ORDER BY path').all(),
      own: db.prepare('SELECT * FROM metric_ownership ORDER BY path, author_id').all(),
    });
    const before = snapshot();
    run();
    expect(snapshot()).toEqual(before);
    expect(before.own).toHaveLength(4);
  });

  it('runTransform outside a pipeline run computes ownership when HEAD history is present', () => {
    db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();
    expect(fileRow('src/app.js')).toMatchObject({ author_count: 2, bus_factor: 1, top_owner_id: ann });
  });
});
