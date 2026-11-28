// Snapshot per analysed commit, retention and pruning (TREND-003, epic 14
// FR-088). Two halves:
//   - the real stages on a small fixture git repo: a second commit leaves the
//     first commit's snapshot and per-commit rows intact, re-analysing a commit
//     replaces its rows, and a rebase / force-push drops the rewritten-away
//     snapshot and prunes the raw rows (commits, blobs, blame) only it used;
//   - applySnapshotRetention on seeded databases: the count cap, the newest
//     snapshot per branch, the always-kept analysed commit, orphaned commits
//     and authors, and the safety rules (unknown reachability, missing history).
// The retention rule itself is documented in src/worker/snapshotRetention.js
// and Architecture §3.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { extractHistoryStage } from '../../../src/worker/stages/extractHistory.js';
import { extractBlameStage } from '../../../src/worker/stages/extractBlame.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage } from '../../../src/worker/stages/loadReporting.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import {
  applySnapshotRetention,
  SNAPSHOT_RETENTION_COUNT,
} from '../../../src/worker/snapshotRetention.js';
import { makeTempDb, seedCommit, seedHistory, seedBlame, fakeBlobSha } from '../main/queries/seedInsightDb.js';

const T0 = Date.UTC(2026, 0, 15, 12, 0, 0) / 1000;
const DAY = 24 * 60 * 60;

function git(dir, args, time = T0) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Ann',
      GIT_AUTHOR_EMAIL: 'ann@example.com',
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: 'Ann',
      GIT_COMMITTER_EMAIL: 'ann@example.com',
      GIT_COMMITTER_DATE: `${time} +0000`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function commit(dir, files, message, time) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  git(dir, ['add', '-A'], time);
  git(dir, ['commit', '-q', '--allow-empty', '-m', message], time);
  return git(dir, ['rev-parse', 'HEAD'], time);
}

/** Per-commit tables and the rows a commit has in each. */
const PER_COMMIT_TABLES = [
  'raw_snapshot',
  'raw_tree_entry',
  'metric_file',
  'metric_module',
  'metric_import_edge',
  'metric_ownership',
  'report_snapshot',
  'report_subscore',
  'report_hotspot',
  'report_risk',
];

describe('snapshot per analysed commit, through the real stages (FR-088)', () => {
  let grammars;
  let dir;
  let userDataPath;
  let db;
  let c1;
  let c2;

  beforeAll(async () => {
    grammars = await loadGrammars({ languages: ['javascript'] });
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-retention-'));
    git(dir, ['init', '-q', '-b', 'main']);
    git(dir, ['config', 'core.autocrlf', 'false']);
    git(dir, ['config', 'commit.gpgsign', 'false']);
    c1 = commit(
      dir,
      {
        'src/a.js': "import { b } from './b.js';\nexport function a(x) {\n  if (x) return b();\n  return 0;\n}\n",
        'src/b.js': 'export function b() {\n  return 1;\n}\n',
      },
      'c1',
      T0,
    );
    c2 = commit(dir, { 'src/two.js': "import { a } from './a.js';\nexport const two = () => a(2);\n" }, 'c2', T0 + DAY);
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(dir, { userDataPath });
  });

  afterEach(() => {
    if (db?.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const stages = () => [
    { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) },
    extractHistoryStage,
    extractBlameStage,
    transformStage,
    loadReportingStage,
  ];
  const analyse = (headSha) => {
    const out = runPipeline({ db, stages: stages(), startRun: { repoPath: dir, repoId: repoId(dir), headSha, branch: 'main' } });
    expect(out.status).toBe('done');
    return out;
  };
  const rowsOf = (sha) =>
    Object.fromEntries(PER_COMMIT_TABLES.map((t) => [t, db.prepare(`SELECT * FROM ${t} WHERE commit_sha = ? ORDER BY 1, 2, 3`).all(sha)]));
  const count = (sql, ...args) => db.prepare(sql).pluck().get(...args);

  it("analysing a second commit leaves the first commit's raw_snapshot, report_snapshot and per-commit rows intact", () => {
    git(dir, ['checkout', '-q', c1]);
    analyse(c1);
    const before = rowsOf(c1);
    expect(before.raw_snapshot).toHaveLength(1);
    expect(before.report_snapshot).toHaveLength(1);
    expect(before.metric_file.length).toBeGreaterThan(0);
    expect(before.report_subscore.length).toBeGreaterThan(0);

    git(dir, ['checkout', '-q', 'main']);
    analyse(c2);

    const after = rowsOf(c1);
    // analysed_at is the only field a later run may not touch either.
    expect(after).toEqual(before);
    expect(count('SELECT count(*) FROM raw_snapshot')).toBe(2);
    expect(count('SELECT count(*) FROM report_snapshot')).toBe(2);
    expect(count('SELECT count(*) FROM metric_file WHERE commit_sha = ?', c2)).toBe(3);
  });

  it("re-analysing the same commit replaces that commit's rows rather than duplicating them", () => {
    analyse(c1);
    analyse(c2);
    const totals = () => Object.fromEntries(PER_COMMIT_TABLES.map((t) => [t, count(`SELECT count(*) FROM ${t}`)]));
    const first = rowsOf(c2);
    const firstTotals = totals();

    analyse(c2);

    const again = rowsOf(c2);
    expect(totals()).toEqual(firstTotals);
    for (const t of PER_COMMIT_TABLES.filter((name) => !['raw_snapshot', 'report_snapshot'].includes(name))) {
      expect(again[t]).toEqual(first[t]);
    }
    expect(count('SELECT count(*) FROM raw_snapshot WHERE commit_sha = ?', c2)).toBe(1);
    expect(count('SELECT count(*) FROM report_snapshot WHERE commit_sha = ?', c2)).toBe(1);
    // Raw rows are shared, not copied per run.
    expect(count('SELECT count(*) FROM raw_commit')).toBe(2);
  });

  it('after a rebase / force-push, drops the rewritten-away snapshot and prunes the commits, blobs and blame only it used', () => {
    analyse(c1);
    analyse(c2);
    const twoBlob = count("SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = 'src/two.js'", c2);
    expect(count('SELECT count(*) FROM raw_blame_range WHERE blob_sha = ?', twoBlob)).toBeGreaterThan(0);

    // Force-push: c2 is no longer on any ref (the reflog is not a ref).
    git(dir, ['reset', '-q', '--hard', c1]);
    const r = commit(dir, { 'src/r.js': 'export const r = 1;\n' }, 'rewritten', T0 + 3 * DAY);
    const out = analyse(r);

    // c1 is still an ancestor of main: kept. c2 is orphaned: gone, with
    // everything that hung off it.
    expect(db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY commit_sha').pluck().all()).toEqual([c1, r].sort());
    expect(count('SELECT count(*) FROM report_snapshot WHERE commit_sha = ?', c2)).toBe(0);
    expect(count('SELECT count(*) FROM metric_file WHERE commit_sha = ?', c2)).toBe(0);
    expect(count('SELECT count(*) FROM raw_commit WHERE sha = ?', c2)).toBe(0);
    expect(count('SELECT count(*) FROM raw_commit_file WHERE commit_sha = ?', c2)).toBe(0);
    expect(count('SELECT count(*) FROM raw_blob WHERE blob_sha = ?', twoBlob)).toBe(0);
    expect(count('SELECT count(*) FROM raw_blob_content WHERE blob_sha = ?', twoBlob)).toBe(0);
    expect(count('SELECT count(*) FROM raw_symbol WHERE blob_sha = ?', twoBlob)).toBe(0);
    expect(count('SELECT count(*) FROM raw_blame_range WHERE blob_sha = ?', twoBlob)).toBe(0);
    // FTS stays in step with raw_blob_content.
    expect(count("SELECT count(*) FROM raw_content_fts WHERE raw_content_fts MATCH 'two'")).toBe(0);
    // What the kept snapshots use is still there.
    expect(db.prepare('SELECT sha FROM raw_commit ORDER BY sha').pluck().all()).toEqual([c1, r].sort());
    expect(count('SELECT count(*) FROM report_snapshot WHERE commit_sha = ?', c1)).toBe(1);
    expect(count('SELECT count(*) FROM raw_blame_range WHERE commit_sha = ?', c1)).toBeGreaterThan(0);
    expect(out.retention).toMatchObject({ snapshotsDeleted: 1, commitsDeleted: 1 });
    expect(out.retention.blobsDeleted).toBeGreaterThanOrEqual(1);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('applySnapshotRetention (retention rule)', () => {
  let t;
  const sha = (n) => String(n).repeat(40).slice(0, 40);
  const S1 = sha(1);
  const S2 = sha(2);
  const S3 = sha(3);
  const S4 = sha(4);
  const ORPHAN = sha(9);
  const onRef = () => true;

  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  const count = (sql, ...args) => t.db.prepare(sql).pluck().get(...args);
  const snapshots = () => t.db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY commit_sha').pluck().all();

  /** Linear history S1 <- S2 <- S3 <- S4, each analysed in order, each with one file of its own. */
  function seedLinear({ branches = ['main', 'main', 'main', 'main'] } = {}) {
    seedHistory(t.db, [
      { sha: S1, committedAt: 100, subject: 's1', files: [{ path: 'one.js', changeType: 'A' }] },
      { sha: S2, parents: [S1], committedAt: 200, subject: 's2', files: [{ path: 'two.js', changeType: 'A' }] },
      { sha: S3, parents: [S2], committedAt: 300, subject: 's3', files: [{ path: 'three.js', changeType: 'A' }] },
      { sha: S4, parents: [S3], committedAt: 400, subject: 's4', files: [{ path: 'four.js', changeType: 'A' }] },
    ]);
    const shared = { path: 'shared.js', lines: 2, sha: fakeBlobSha('shared') };
    [S1, S2, S3, S4].forEach((s, i) => {
      seedCommit(t.db, {
        commitSha: s,
        branch: branches[i],
        committedAt: (i + 1) * 100,
        analysedAt: 1000 + i,
        files: [shared, { path: `only-${i + 1}.js`, lines: 3 }],
      });
    });
  }

  it('keeps the newest SNAPSHOT_RETENTION_COUNT snapshots by default', () => {
    expect(Number.isInteger(SNAPSHOT_RETENTION_COUNT)).toBe(true);
    expect(SNAPSHOT_RETENTION_COUNT).toBeGreaterThanOrEqual(2);
    seedLinear();
    const stats = applySnapshotRetention(t.db, { commitSha: S4, isCommitOnRef: onRef });
    expect(snapshots()).toEqual([S1, S2, S3, S4]);
    expect(stats.snapshotsDeleted).toBe(0);
  });

  it('drops snapshots beyond the count cap and prunes the blobs only they used, keeping commits still reachable', () => {
    seedLinear();
    const onlyOne = count("SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = 'only-1.js'", S1);
    const stats = applySnapshotRetention(t.db, { commitSha: S4, keepCount: 2, isCommitOnRef: onRef });

    expect(snapshots()).toEqual([S3, S4]);
    expect(count('SELECT count(*) FROM raw_blob WHERE blob_sha = ?', onlyOne)).toBe(0);
    expect(count('SELECT count(*) FROM raw_blob_content WHERE blob_sha = ?', onlyOne)).toBe(0);
    // A blob a kept snapshot still uses stays.
    expect(count('SELECT count(*) FROM raw_blob WHERE blob_sha = ?', fakeBlobSha('shared'))).toBe(1);
    // S1 and S2 are ancestors of the kept S3 and S4: their history stays.
    expect(count('SELECT count(*) FROM raw_commit')).toBe(4);
    expect(stats).toMatchObject({ snapshotsDeleted: 2, blobsDeleted: 2, commitsDeleted: 0 });
    expect(t.db.pragma('foreign_key_check')).toEqual([]);
  });

  it('keeps the newest snapshot of each branch even beyond the count cap', () => {
    seedLinear({ branches: ['release', 'main', 'main', 'main'] });
    applySnapshotRetention(t.db, { commitSha: S4, keepCount: 1, isCommitOnRef: onRef });
    expect(snapshots()).toEqual([S1, S4]);
  });

  it('drops a snapshot whose commit is on no ref any more (rebase, force-push, deleted branch), even inside the cap', () => {
    seedLinear();
    const stats = applySnapshotRetention(t.db, { commitSha: S4, isCommitOnRef: (s) => s !== S2 });
    // S2 itself is still an ancestor of S3, so its raw_commit row stays.
    expect(snapshots()).toEqual([S1, S3, S4]);
    expect(count('SELECT count(*) FROM raw_commit WHERE sha = ?', S2)).toBe(1);
    expect(stats.snapshotsDeleted).toBe(1);
  });

  it('keeps a snapshot whose reachability git cannot tell (null)', () => {
    seedLinear();
    applySnapshotRetention(t.db, { commitSha: S4, isCommitOnRef: () => null });
    expect(snapshots()).toEqual([S1, S2, S3, S4]);
  });

  it('always keeps the analysed commit, even when it is on no ref (detached HEAD)', () => {
    seedLinear();
    applySnapshotRetention(t.db, { commitSha: S4, keepCount: 1, isCommitOnRef: () => false });
    expect(snapshots()).toEqual([S4]);
  });

  it('deletes orphaned commits (and authors only they used) that no remaining snapshot reaches, with their files and blame', () => {
    seedLinear();
    // A rewritten-away branch tip: in raw_commit, reached by no snapshot.
    seedHistory(t.db, [
      { sha: ORPHAN, parents: [S3], committedAt: 350, subject: 'old tip', author: 'Gone Person', files: [{ path: 'gone.js', changeType: 'A' }] },
    ]);
    // Blame of a kept blob, credited to a reachable commit.
    seedBlame(t.db, S4, 'only-4.js', [{ start: 1, count: 3, sha: S4 }]);
    const stats = applySnapshotRetention(t.db, { commitSha: S4, isCommitOnRef: onRef });

    expect(count('SELECT count(*) FROM raw_commit WHERE sha = ?', ORPHAN)).toBe(0);
    expect(count('SELECT count(*) FROM raw_commit_file WHERE commit_sha = ?', ORPHAN)).toBe(0);
    expect(count("SELECT count(*) FROM raw_author WHERE name = 'Gone Person'")).toBe(0);
    expect(count("SELECT count(*) FROM raw_author WHERE name = 'Ada'")).toBe(1);
    expect(count('SELECT count(*) FROM raw_commit')).toBe(4);
    expect(stats).toMatchObject({ commitsDeleted: 1, authorsDeleted: 1 });
    expect(t.db.pragma('foreign_key_check')).toEqual([]);
  });

  it('leaves no metric_author row behind for an orphaned author, and keeps an author still used as an identity (AUTHID-002)', () => {
    seedLinear();
    seedHistory(t.db, [
      { sha: ORPHAN, parents: [S3], committedAt: 350, subject: 'old tip', author: 'Gone Person', files: [{ path: 'gone.js', changeType: 'A' }] },
    ]);
    const id = (name) => count('SELECT id FROM raw_author WHERE name = ?', name);
    const ada = id('Ada');
    const gone = id('Gone Person');
    // An orphaned author that is the identity of a kept one: deleting it would break identity_id.
    const alias = t.db.prepare("INSERT INTO raw_author (name, email) VALUES ('Alias', 'alias@example.com')").run().lastInsertRowid;
    const kept = t.db.prepare("INSERT INTO raw_author (name, email) VALUES ('Kept', 'kept@example.com')").run().lastInsertRowid;
    t.db.prepare('UPDATE raw_commit SET committer_id = ? WHERE sha = ?').run(kept, S4);
    const insert = t.db.prepare("INSERT INTO metric_author (author_id, identity_id, kind, merge_rule, display_name) VALUES (?, ?, 'human', ?, ?)");
    insert.run(ada, ada, 'none', 'Ada');
    insert.run(gone, gone, 'none', 'Gone Person');
    insert.run(alias, alias, 'none', 'Alias');
    insert.run(kept, alias, 'email', 'Alias');

    applySnapshotRetention(t.db, { commitSha: S4, isCommitOnRef: onRef });

    expect(count("SELECT count(*) FROM raw_author WHERE name = 'Gone Person'")).toBe(0);
    expect(count('SELECT count(*) FROM metric_author WHERE author_id = ?', gone)).toBe(0);
    expect(count('SELECT count(*) FROM metric_author WHERE author_id NOT IN (SELECT id FROM raw_author)')).toBe(0);
    expect(count('SELECT count(*) FROM metric_author WHERE author_id = ?', ada)).toBe(1);
    expect(count('SELECT count(*) FROM raw_author WHERE id = ?', alias)).toBe(1);
    expect(count('SELECT identity_id FROM metric_author WHERE author_id = ?', kept)).toBe(alias);
    expect(t.db.pragma('foreign_key_check')).toEqual([]);
  });

  it('keeps a commit that blame of a kept file still credits, even when no snapshot reaches it', () => {
    seedLinear();
    seedHistory(t.db, [{ sha: ORPHAN, committedAt: 50, subject: 'grafted', files: [] }]);
    seedBlame(t.db, S4, 'only-4.js', [{ start: 1, count: 3, sha: ORPHAN }]);
    applySnapshotRetention(t.db, { commitSha: S4, isCommitOnRef: onRef });
    expect(count('SELECT count(*) FROM raw_commit WHERE sha = ?', ORPHAN)).toBe(1);
  });

  it('deletes blame ranges of a (blob, path) no remaining snapshot has', () => {
    seedLinear();
    seedBlame(t.db, S1, 'only-1.js', [{ start: 1, count: 3, sha: S1 }]);
    seedBlame(t.db, S4, 'shared.js', [{ start: 1, count: 2, sha: S1 }]);
    // Same blob, a path that is in no tree (renamed away in a dropped snapshot).
    t.db
      .prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, 1, 2, ?)')
      .run(fakeBlobSha('shared'), 'old-name.js', S1);
    const stats = applySnapshotRetention(t.db, { commitSha: S4, keepCount: 2, isCommitOnRef: onRef });

    expect(count("SELECT count(*) FROM raw_blame_range WHERE path = 'only-1.js'")).toBe(0);
    expect(count("SELECT count(*) FROM raw_blame_range WHERE path = 'old-name.js'")).toBe(0);
    expect(count("SELECT count(*) FROM raw_blame_range WHERE path = 'shared.js'")).toBe(1);
    expect(stats.blameRangesDeleted).toBe(2);
  });

  it('prunes no commits when a kept snapshot has no history in raw_commit (shallow or skipped), so nothing reachable is lost', () => {
    seedLinear();
    const NO_HISTORY = sha(7);
    seedHistory(t.db, [{ sha: ORPHAN, committedAt: 50, subject: 'unreached', files: [] }]);
    seedCommit(t.db, { commitSha: NO_HISTORY, analysedAt: 2000, files: [{ path: 'x.js', lines: 1 }] });
    const stats = applySnapshotRetention(t.db, { commitSha: NO_HISTORY, isCommitOnRef: onRef });
    expect(count('SELECT count(*) FROM raw_commit WHERE sha = ?', ORPHAN)).toBe(1);
    expect(stats.commitsDeleted).toBe(0);
  });

  it('keeps a blob an AI citation of a kept answer points at', () => {
    seedLinear();
    const cited = count("SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = 'only-1.js'", S1);
    const answerId = Number(
      t.db
        .prepare("INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at) VALUES (?, 'q', 'a', 'ollama', 'm', 1)")
        .run(S4).lastInsertRowid,
    );
    t.db
      .prepare("INSERT INTO ai_citation (answer_id, ordinal, path, blob_sha, start_line, end_line, is_valid) VALUES (?, 1, 'only-1.js', ?, 1, 1, 1)")
      .run(answerId, cited);
    applySnapshotRetention(t.db, { commitSha: S4, keepCount: 2, isCommitOnRef: onRef });
    expect(count('SELECT count(*) FROM raw_blob WHERE blob_sha = ?', cited)).toBe(1);
    expect(t.db.pragma('foreign_key_check')).toEqual([]);
  });
});

describe('Schema.ddl indexes for pruning', () => {
  it('indexes raw_blame_range.commit_sha and raw_commit.committer_id (FK checks when commits and authors are deleted)', () => {
    const t = makeTempDb();
    try {
      const indexes = t.db.prepare("SELECT name, tbl_name FROM sqlite_schema WHERE type = 'index'").all();
      const cols = (name) => t.db.prepare(`PRAGMA index_info(${name})`).all().map((c) => c.name);
      const blame = indexes.find((i) => i.tbl_name === 'raw_blame_range' && cols(i.name).join() === 'commit_sha');
      const committer = indexes.find((i) => i.tbl_name === 'raw_commit' && cols(i.name).join() === 'committer_id');
      expect(blame).toBeTruthy();
      expect(committer).toBeTruthy();
    } finally {
      t.cleanup();
    }
  });
});
