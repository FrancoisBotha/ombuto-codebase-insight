// Transform ownership over human identities (AUTHID-005, epic 46 FR-225):
// metric_ownership has one row per (file, identity), bot and agent rows keep
// their lines but are never the top owner, and metric_file / metric_module
// bus factor count human identities only.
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
  { path: 'src/gen.js', lines: 8 }, // agent and bot lines only
  { path: 'src/unblamed.js', lines: 3 }, // no raw_blame_range rows
  { path: 'tools/agent.js', lines: 5 }, // the only code file of its module: agent only
];

describe('transform stage · ownership over human identities', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const authorId = (name, email) => db.prepare('SELECT id FROM raw_author WHERE name = ? AND email = ?').get(name, email).id;
  let a1;
  let a2;
  let agent;
  let bot;
  let bob;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const all = FILES.map((f) => ({ path: f.path, changeType: 'A' }));
    // Alice has two author records whose emails differ only in case: one identity (FR-224 rule b).
    seedHistory(db, [
      { sha: H1, committedAt: 1000, author: 'Alice', email: 'alice@example.com', subject: 'add', files: all },
      { sha: H2, parents: [H1], committedAt: 2000, author: 'Alice', email: 'Alice@Example.com', subject: 'edit', files: [{ path: 'src/app.js' }] },
      {
        sha: H3,
        parents: [H2],
        committedAt: 3000,
        author: 'Cursor Agent',
        email: 'cursoragent@cursor.com',
        subject: 'agent',
        files: [{ path: 'src/app.js' }, { path: 'src/gen.js' }, { path: 'tools/agent.js' }],
      },
      { sha: H4, parents: [H3], committedAt: 4000, author: 'dependabot[bot]', email: 'support@github.com', subject: 'bump', files: [{ path: 'src/gen.js' }] },
      { sha: H5, parents: [H4], committedAt: 5000, author: 'Bob', email: 'bob@example.com', subject: 'fix', files: [{ path: 'src/app.js' }] },
      { sha: COMMIT_A, parents: [H5], committedAt: 6000, author: 'Bob', email: 'bob@example.com', subject: 'head', files: [] },
    ]);
    a1 = authorId('Alice', 'alice@example.com');
    a2 = authorId('Alice', 'Alice@Example.com');
    agent = authorId('Cursor Agent', 'cursoragent@cursor.com');
    bot = authorId('dependabot[bot]', 'support@github.com');
    bob = authorId('Bob', 'bob@example.com');

    const range = db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)');
    // src/app.js: Alice 30 + 30 (two records), agent 30, Bob 10.
    range.run(blob('src/app.js'), 'src/app.js', 1, 30, H1);
    range.run(blob('src/app.js'), 'src/app.js', 31, 30, H2);
    range.run(blob('src/app.js'), 'src/app.js', 61, 30, H3);
    range.run(blob('src/app.js'), 'src/app.js', 91, 10, H5);
    // src/gen.js: agent 6, bot 2, no human line.
    range.run(blob('src/gen.js'), 'src/gen.js', 1, 6, H3);
    range.run(blob('src/gen.js'), 'src/gen.js', 7, 2, H4);
    // tools/agent.js: agent 5.
    range.run(blob('tools/agent.js'), 'tools/agent.js', 1, 5, H3);
  });

  afterEach(() => t.cleanup());

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_history', label: 'Extract history', run: () => 0 }, transformStage],
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
  const fileRow = (p) => db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, p);
  const ownership = (p) =>
    db
      .prepare('SELECT author_id, lines_owned, commit_count, share FROM metric_ownership WHERE commit_sha = ? AND path = ? ORDER BY lines_owned DESC, author_id')
      .all(COMMIT_A, p);
  const moduleOf = (p) =>
    db.prepare('SELECT m.bus_factor FROM metric_module m JOIN metric_file f ON f.commit_sha = m.commit_sha AND f.module_path = m.module_path WHERE f.commit_sha = ? AND f.path = ?').get(COMMIT_A, p);

  it('the identities resolve as the fixture expects', () => {
    expect(run().status).toBe('done');
    const ident = (id) => db.prepare('SELECT identity_id, kind FROM metric_author WHERE author_id = ?').get(id);
    expect(ident(a1)).toEqual({ identity_id: Math.min(a1, a2), kind: 'human' });
    expect(ident(a2)).toEqual({ identity_id: Math.min(a1, a2), kind: 'human' });
    expect(ident(agent).kind).toBe('agent');
    expect(ident(bot).kind).toBe('bot');
    expect(ident(bob).kind).toBe('human');
  });

  it('writes one metric_ownership row per (file, identity), summing lines and commits over its records', () => {
    run();
    const alice = Math.min(a1, a2);
    expect(ownership('src/app.js')).toEqual([
      { author_id: alice, lines_owned: 60, commit_count: 2, share: 60 / 70 },
      { author_id: agent, lines_owned: 30, commit_count: 1, share: 30 / 100 },
      { author_id: bob, lines_owned: 10, commit_count: 1, share: 10 / 70 },
    ]);
  });

  it('fixture: A (30 + 30), agent X (30), human B (10) → author_count 2, bus_factor 1, top owner A at 60/70', () => {
    run();
    expect(fileRow('src/app.js')).toMatchObject({
      author_count: 2,
      bus_factor: 1,
      top_owner_id: Math.min(a1, a2),
      top_owner_share: 60 / 70,
    });
  });

  it('a blamed file with no human-owned line keeps machine rows, bus_factor 0, author_count 0 and no top owner', () => {
    run();
    expect(fileRow('src/gen.js')).toMatchObject({ author_count: 0, bus_factor: 0, top_owner_id: null, top_owner_share: null });
    expect(ownership('src/gen.js')).toEqual([
      { author_id: agent, lines_owned: 6, commit_count: 1, share: 6 / 8 },
      { author_id: bot, lines_owned: 2, commit_count: 1, share: 2 / 8 },
    ]);
  });

  it('files without blame keep NULL in every ownership column', () => {
    run();
    expect(fileRow('src/unblamed.js')).toMatchObject({ author_count: null, bus_factor: null, top_owner_id: null, top_owner_share: null });
    expect(ownership('src/unblamed.js')).toEqual([]);
  });

  it('metric_module.bus_factor counts human identities; a module owned only by an agent is 0', () => {
    run();
    // src: Alice 60, Bob 10 human lines (agent 36 and bot 2 left out) → 1.
    expect(moduleOf('src/app.js').bus_factor).toBe(1);
    expect(moduleOf('tools/agent.js').bus_factor).toBe(0);
  });
});
