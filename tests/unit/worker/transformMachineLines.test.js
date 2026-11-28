// Transform fills metric_file.machine_lines and assisted_lines from blame
// (AUTHID-006, epic 46 FR-226).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, seedHistory, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);
const H4 = '4'.repeat(40);
const H5 = '5'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 100 },
  { path: 'src/human.js', lines: 4 },
  { path: 'src/unblamed.js', lines: 3 },
];

describe('transform stage · machine-authored and agent-assisted lines', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const all = FILES.map((f) => ({ path: f.path, changeType: 'A' }));
    seedHistory(db, [
      { sha: H1, committedAt: 1000, author: 'Alice', email: 'alice@example.com', subject: 'add', files: all },
      {
        sha: H2,
        parents: [H1],
        committedAt: 2000,
        author: 'Alice',
        email: 'alice@example.com',
        subject: 'pair with agent',
        body: 'Details.\n\nco-authored-by: Claude <noreply@anthropic.com>',
        files: [{ path: 'src/app.js' }],
      },
      { sha: H3, parents: [H2], committedAt: 3000, author: 'Cursor Agent', email: 'cursoragent@cursor.com', subject: 'agent', files: [{ path: 'src/app.js' }] },
      { sha: H4, parents: [H3], committedAt: 4000, author: 'dependabot[bot]', email: 'support@github.com', subject: 'bump', files: [{ path: 'src/app.js' }] },
      {
        sha: H5,
        parents: [H4],
        committedAt: 5000,
        author: 'Bob',
        email: 'bob@example.com',
        subject: 'quote',
        // A quoted trailer above the trailer block, and a human co-author: not assisted.
        body: 'Upstream said:\n\n    Co-authored-by: Claude <noreply@anthropic.com>\n\nCo-authored-by: Ann <ann@example.com>',
        files: [{ path: 'src/app.js' }, { path: 'src/human.js' }],
      },
      { sha: COMMIT_A, parents: [H5], committedAt: 6000, author: 'Bob', email: 'bob@example.com', subject: 'head', files: [] },
    ]);
    const range = db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)');
    // src/app.js: Alice 40, Alice + agent trailer 20, agent 15, bot 5, Bob (quoted trailer) 20.
    range.run(blob('src/app.js'), 'src/app.js', 1, 40, H1);
    range.run(blob('src/app.js'), 'src/app.js', 41, 10, H2);
    range.run(blob('src/app.js'), 'src/app.js', 51, 15, H3);
    range.run(blob('src/app.js'), 'src/app.js', 66, 10, H2);
    range.run(blob('src/app.js'), 'src/app.js', 76, 5, H4);
    range.run(blob('src/app.js'), 'src/app.js', 81, 20, H5);
    // src/human.js: Alice 2, Bob 2.
    range.run(blob('src/human.js'), 'src/human.js', 1, 2, H1);
    range.run(blob('src/human.js'), 'src/human.js', 3, 2, H5);
  });

  afterEach(() => t.cleanup());

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_history', label: 'Extract history', run: () => 0 }, transformStage],
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
  const fileRow = (p) =>
    db.prepare('SELECT machine_lines, assisted_lines FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, p);

  it('machine_lines counts lines whose commit author is a bot or agent identity', () => {
    expect(run().status).toBe('done');
    expect(fileRow('src/app.js').machine_lines).toBe(20);
  });

  it('assisted_lines counts human commits with an agent Co-authored-by trailer, ignoring quoted ones', () => {
    run();
    expect(fileRow('src/app.js').assisted_lines).toBe(20);
  });

  it('is 0 and 0 for a blamed file with neither, and NULL for a file without blame', () => {
    run();
    expect(fileRow('src/human.js')).toEqual({ machine_lines: 0, assisted_lines: 0 });
    expect(fileRow('src/unblamed.js')).toEqual({ machine_lines: null, assisted_lines: null });
  });

  it('machine + assisted lines never exceed the blamed lines', () => {
    run();
    const rows = db
      .prepare(
        `SELECT f.path, f.machine_lines + f.assisted_lines AS m,
                (SELECT SUM(r.line_count) FROM raw_tree_entry t JOIN raw_blame_range r ON r.blob_sha = t.blob_sha AND r.path = t.path
                  WHERE t.commit_sha = f.commit_sha AND t.path = f.path) AS blamed
           FROM metric_file f WHERE f.commit_sha = ? AND f.machine_lines IS NOT NULL`,
      )
      .all(COMMIT_A);
    expect(rows.length).toBe(2);
    for (const r of rows) expect(r.m).toBeLessThanOrEqual(r.blamed);
  });
});
