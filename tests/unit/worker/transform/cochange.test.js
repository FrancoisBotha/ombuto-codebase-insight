// Co-change pairs (MODST-004, FR-039, NFR-011): files that change together
// over the history window, with support, confidence and has_import_edge.
// The pure computation runs on synthetic commit lists; the last block runs the
// Transform stage against a seeded insight.db.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  computeCochange,
  MAX_FILES_PER_COMMIT,
  MIN_CO_COMMITS,
  MIN_CONFIDENCE,
} from '../../../../src/worker/transform/cochange.js';
import { transformStage, runTransform } from '../../../../src/worker/stages/transform.js';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { loadReportingStage } from '../../../../src/worker/stages/loadReporting.js';
import { getCochangePartners } from '../../../../src/main/queries/moduleQueries.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

/** Synthetic commit: sha plus modified paths (change type M unless given). */
const commit = (sha, paths) => ({
  sha,
  files: paths.map((p) => (typeof p === 'string' ? { path: p, oldPath: null, changeType: 'M' } : p)),
});

/** No thresholds: every pair that co-changes at least once is kept. */
const NO_THRESHOLDS = { minCoCommits: 1, minConfidence: 0 };

const pairOf = (rows, a, b) => rows.find((r) => r.pathA === a && r.pathB === b);

describe('computeCochange', () => {
  it('documents a large-commit limit and minimum thresholds as constants', () => {
    expect(MAX_FILES_PER_COMMIT).toBe(50);
    expect(MIN_CO_COMMITS).toBe(3);
    expect(MIN_CONFIDENCE).toBeGreaterThan(0);
    expect(MIN_CONFIDENCE).toBeLessThan(1);
  });

  it('stores each pair once with path_a < path_b, whatever order the commit lists files in', () => {
    const rows = computeCochange({
      headPaths: ['b.js', 'a.js', 'c.js'],
      commitsNewestFirst: [commit('3', ['c.js', 'a.js']), commit('2', ['b.js', 'a.js']), commit('1', ['a.js', 'b.js'])],
      ...NO_THRESHOLDS,
    });
    expect(rows.map((r) => [r.pathA, r.pathB])).toEqual([
      ['a.js', 'b.js'],
      ['a.js', 'c.js'],
    ]);
    for (const r of rows) expect(r.pathA < r.pathB).toBe(true);
    expect(pairOf(rows, 'a.js', 'b.js').coCommits).toBe(2);
  });

  it('computes support = co_commits / commits in window and confidence = co_commits / min(commits touching a, b)', () => {
    // a: 4 commits, b: 2 commits, together in 2. Window has 5 commits.
    const rows = computeCochange({
      headPaths: ['a.js', 'b.js', 'c.js'],
      commitsNewestFirst: [
        commit('5', ['a.js', 'b.js']),
        commit('4', ['a.js']),
        commit('3', ['c.js']),
        commit('2', ['a.js', 'b.js']),
        commit('1', ['a.js']),
      ],
      ...NO_THRESHOLDS,
    });
    const ab = pairOf(rows, 'a.js', 'b.js');
    expect(ab.coCommits).toBe(2);
    expect(ab.support).toBeCloseTo(2 / 5, 10);
    expect(ab.confidence).toBeCloseTo(2 / Math.min(4, 2), 10);
    expect(rows).toHaveLength(1); // c.js never changes with another file
  });

  it('skips commits touching more than MAX_FILES_PER_COMMIT files, for pairs and for every count', () => {
    const big = Array.from({ length: MAX_FILES_PER_COMMIT + 1 }, (_, i) => `f${String(i).padStart(3, '0')}.js`);
    const atLimit = big.slice(0, MAX_FILES_PER_COMMIT);
    const rows = computeCochange({
      headPaths: big,
      commitsNewestFirst: [commit('3', big), commit('2', ['f000.js', 'f001.js']), commit('1', atLimit)],
      ...NO_THRESHOLDS,
    });
    // The 51-file commit adds no pair; the 50-file commit (at the limit) does.
    const p01 = pairOf(rows, 'f000.js', 'f001.js');
    expect(p01.coCommits).toBe(2);
    expect(p01.support).toBeCloseTo(2 / 2, 10); // the skipped commit is not in the denominator
    expect(p01.confidence).toBe(1);
    expect(rows.some((r) => r.pathB === big[MAX_FILES_PER_COMMIT])).toBe(false);
    expect(rows).toHaveLength((MAX_FILES_PER_COMMIT * (MAX_FILES_PER_COMMIT - 1)) / 2);
  });

  it('drops pairs below the minimum co_commits and confidence thresholds', () => {
    const history = [
      commit('6', ['a.js', 'b.js']),
      commit('5', ['a.js', 'b.js']),
      commit('4', ['a.js', 'c.js']), // a+c once only
      commit('3', ['d.js', 'e.js']),
      commit('2', ['d.js', 'e.js']),
      commit('1', ['d.js']),
    ];
    for (let i = 0; i < 6; i++) history.push(commit(`x${i}`, ['d.js']), commit(`y${i}`, ['e.js']));
    const rows = computeCochange({
      headPaths: ['a.js', 'b.js', 'c.js', 'd.js', 'e.js'],
      commitsNewestFirst: history,
      minCoCommits: 2,
      minConfidence: 0.3,
    });
    // a+b: 2 co-commits, confidence 2/2 → kept. a+c: 1 co-commit → dropped.
    // d+e: 2 co-commits, confidence 2/min(9, 8) = 0.25 → dropped.
    expect(rows.map((r) => [r.pathA, r.pathB])).toEqual([['a.js', 'b.js']]);
  });

  it('applies the module thresholds by default', () => {
    const once = computeCochange({ headPaths: ['a.js', 'b.js'], commitsNewestFirst: [commit('1', ['a.js', 'b.js'])] });
    expect(MIN_CO_COMMITS).toBeGreaterThan(1);
    expect(once).toEqual([]);
    const many = Array.from({ length: MIN_CO_COMMITS }, (_, i) => commit(`${i}`, ['a.js', 'b.js']));
    expect(computeCochange({ headPaths: ['a.js', 'b.js'], commitsNewestFirst: many })).toHaveLength(1);
  });

  it('sets has_import_edge = 1 for an edge in either direction, 0 otherwise', () => {
    const rows = computeCochange({
      headPaths: ['a.js', 'b.js', 'c.js', 'd.js'],
      commitsNewestFirst: [commit('2', ['a.js', 'b.js', 'c.js', 'd.js'])],
      importEdges: [
        { fromPath: 'a.js', toPath: 'b.js' }, // a → b
        { fromPath: 'd.js', toPath: 'c.js' }, // d → c, stored as (c, d)
        { fromPath: 'x.js', toPath: 'a.js' }, // unrelated
      ],
      ...NO_THRESHOLDS,
    });
    const flag = (a, b) => pairOf(rows, a, b).hasImportEdge;
    expect(flag('a.js', 'b.js')).toBe(1);
    expect(flag('c.js', 'd.js')).toBe(1);
    expect(flag('a.js', 'c.js')).toBe(0);
    expect(flag('a.js', 'd.js')).toBe(0);
    expect(flag('b.js', 'c.js')).toBe(0);
    expect(flag('b.js', 'd.js')).toBe(0);
  });

  it('pairs only paths that exist at HEAD, following renames to the HEAD path', () => {
    const rows = computeCochange({
      headPaths: ['a.js', 'new.js'],
      commitsNewestFirst: [
        commit('3', ['a.js', { path: 'new.js', oldPath: 'old.js', changeType: 'R' }]),
        commit('2', ['a.js', 'old.js', 'gone.js']),
        commit('1', ['a.js', 'gone.js']),
      ],
      ...NO_THRESHOLDS,
    });
    expect(rows.map((r) => [r.pathA, r.pathB, r.coCommits])).toEqual([['a.js', 'new.js', 2]]);
  });

  it('pairs only source and test files (STRAC-006, FR-238)', () => {
    const head = ['a.ts', 'b.ts', 'a.test.ts', 'package.json', 'package-lock.json', 'README.md', '__snapshots__/a.test.ts.snap'];
    const rows = computeCochange({
      headPaths: head,
      commitsNewestFirst: [commit('2', head), commit('1', head)],
      ...NO_THRESHOLDS,
    });
    expect(rows.map((r) => [r.pathA, r.pathB])).toEqual([
      ['a.test.ts', 'a.ts'],
      ['a.test.ts', 'b.ts'],
      ['a.ts', 'b.ts'],
    ]);
  });

  it('counts a commit in the window only when it has at least one source or test file', () => {
    const rows = computeCochange({
      headPaths: ['a.ts', 'b.ts', 'package.json', 'package-lock.json', 'README.md'],
      commitsNewestFirst: [
        commit('6', ['a.ts', 'b.ts']),
        commit('5', ['package.json', 'package-lock.json']), // no code: not in the window
        commit('4', ['a.ts', 'b.ts', 'package.json']), // code and a manifest: counts
        commit('3', ['README.md']), // no code: not in the window
        commit('2', ['a.ts', 'README.md']), // counts
        commit('1', ['a.ts', 'b.ts']),
      ],
      ...NO_THRESHOLDS,
    });
    expect(rows).toHaveLength(1);
    const ab = pairOf(rows, 'a.ts', 'b.ts');
    expect(ab.coCommits).toBe(3);
    expect(ab.support).toBeCloseTo(3 / 4, 10);
    expect(ab.confidence).toBeCloseTo(3 / 3, 10);
  });

  it('takes the role from roleOf when given (a generated file is not paired)', () => {
    const rows = computeCochange({
      headPaths: ['a.ts', 'b.ts', 'gen.ts'],
      commitsNewestFirst: [commit('1', ['a.ts', 'b.ts', 'gen.ts'])],
      roleOf: (p) => (p === 'gen.ts' ? 'generated' : 'source'),
      ...NO_THRESHOLDS,
    });
    expect(rows.map((r) => [r.pathA, r.pathB])).toEqual([['a.ts', 'b.ts']]);
  });

  it('produces zero rows for an empty history', () => {
    expect(computeCochange({ headPaths: ['a.js'], commitsNewestFirst: [] })).toEqual([]);
    expect(computeCochange({ headPaths: [], commitsNewestFirst: [commit('1', ['a.js', 'b.js'])], ...NO_THRESHOLDS })).toEqual([]);
  });
});

// --- Transform stage → metric_cochange -------------------------------------

const H = (n) => String(n).repeat(40);

/** Seeds raw_commit / raw_commit_file; `commits` oldest first, linear parents. */
function seedHistory(db, commits) {
  const authorId = Number(db.prepare("INSERT INTO raw_author (name, email) VALUES ('Ann', 'ann@example.com')").run().lastInsertRowid);
  const insertCommit = db.prepare(`
    INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject, body)
    VALUES (?, ?, ?, ?, ?, ?, 'subject', NULL)`);
  const insertFile = db.prepare(`
    INSERT INTO raw_commit_file (commit_sha, path, old_path, change_type, lines_added, lines_deleted)
    VALUES (?, ?, NULL, ?, 1, 0)`);
  let parent = '';
  for (const c of commits) {
    insertCommit.run(c.sha, authorId, authorId, c.at, c.at, parent);
    for (const p of c.files) insertFile.run(c.sha, p, c.type ?? 'M');
    parent = c.sha;
  }
}

describe('transform stage · metric_cochange', () => {
  let t;
  let db;
  const FILES = [
    { path: 'src/a.js', content: "import './b.js';\n" },
    { path: 'src/b.js', content: 'export const b = 1;\n' },
    { path: 'src/c.js', content: 'export const c = 1;\n' },
  ];

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    // src/a.js imports ./b.js; Transform resolves it into metric_import_edge.
    db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, './b.js', 'static', NULL, 1)").run(
      fakeBlobSha(`${COMMIT_A}:src/a.js`),
    );
  });
  afterEach(() => t.cleanup());

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' });
  const fakeHistoryStage = (result) => ({ id: 'extract_history', label: 'Extract history', run: () => result });
  const run = (historyResult = 0) =>
    runPipeline({ db, stages: [fakeHistoryStage(historyResult), transformStage], startRun: startRun() });
  const rows = () => db.prepare('SELECT * FROM metric_cochange WHERE commit_sha = ? ORDER BY path_a, path_b').all(COMMIT_A);

  const seedTypical = () =>
    seedHistory(db, [
      { sha: H(1), at: 1000, files: ['src/a.js', 'src/b.js', 'src/c.js'], type: 'A' },
      { sha: H(2), at: 2000, files: ['src/a.js', 'src/c.js'] },
      { sha: H(3), at: 3000, files: ['src/a.js', 'src/b.js'] },
      { sha: H(4), at: 4000, files: ['src/a.js', 'src/c.js'] },
      { sha: H(5), at: 4500, files: ['src/a.js', 'src/b.js'] },
      { sha: COMMIT_A, at: 5000, files: ['src/a.js', 'src/b.js'] },
    ]);

  it('writes metric_cochange rows with support, confidence and has_import_edge', () => {
    seedTypical();
    expect(run().status).toBe('done');
    expect(rows()).toEqual([
      // a+b: 4 of 6 commits; a touched 6, b touched 4 → confidence 1. a imports b.
      { commit_sha: COMMIT_A, path_a: 'src/a.js', path_b: 'src/b.js', co_commits: 4, support: 4 / 6, confidence: 1, has_import_edge: 1 },
      // a+c: 3 of 6; c touched 3 → confidence 1. No import: hidden coupling.
      { commit_sha: COMMIT_A, path_a: 'src/a.js', path_b: 'src/c.js', co_commits: 3, support: 3 / 6, confidence: 1, has_import_edge: 0 },
      // b+c together once only: below MIN_CO_COMMITS, not stored.
    ]);
  });

  it('counts only commits inside the history window (raw_snapshot.history_since)', () => {
    seedTypical();
    db.prepare('UPDATE raw_snapshot SET history_since = 2500 WHERE commit_sha = ?').run(COMMIT_A);
    run();
    // Window holds H3, H4, H5, HEAD: a+b 3/4, a+c 1/4 (dropped).
    expect(rows().map((r) => [r.path_a, r.path_b, r.co_commits, r.support])).toEqual([['src/a.js', 'src/b.js', 3, 3 / 4]]);
  });

  it('is idempotent across re-runs', () => {
    seedTypical();
    run();
    const first = rows();
    run();
    expect(rows()).toEqual(first);
  });

  it('produces zero rows and no error when history is unavailable', () => {
    seedTypical();
    run();
    expect(rows().length).toBeGreaterThan(0);
    const result = run({ skipped: 'History unavailable: shallow clone' });
    expect(result.status).toBe('done');
    expect(rows()).toEqual([]);
  });

  it('produces zero rows and no error for a repo with no raw_commit history at all', () => {
    expect(() => db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))()).not.toThrow();
    expect(rows()).toEqual([]);
    expect(run().status).toBe('done');
    expect(rows()).toEqual([]);
  });
});

// --- STRAC-006: manifest noise and the hidden-coupling risk end to end ------

describe('transform + load_reporting · code-only co-change (STRAC-006)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_history', label: 'Extract history', run: () => 0 }, transformStage, loadReportingStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
  const pairs = () =>
    db
      .prepare('SELECT path_a, path_b, co_commits, has_import_edge FROM metric_cochange WHERE commit_sha = ? ORDER BY path_a, path_b')
      .all(COMMIT_A);
  const hiddenRisks = () =>
    db
      .prepare(
        "SELECT title, target_ref FROM report_risk WHERE commit_sha = ? AND category = 'structure' AND title LIKE 'Hidden coupling%' ORDER BY rank",
      )
      .all(COMMIT_A);
  const hiddenPairsDetail = () =>
    JSON.parse(db.prepare("SELECT detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'structure'").get(COMMIT_A).detail)
      .hidden_coupling_pairs;

  /** `groups`: [{files, times}] oldest first; the newest commit is COMMIT_A. */
  function seedGroups(groups) {
    const lists = [];
    for (const g of groups) for (let i = 0; i < g.times; i++) lists.push(g.files);
    seedHistory(
      db,
      lists.map((files, i) => ({
        sha: i === lists.length - 1 ? COMMIT_A : String(i + 1).padStart(40, 'c'),
        at: 1000 + i,
        files,
      })),
    );
  }

  it('stores only the a.ts/b.ts pair, not the package.json/package-lock.json pair, and it is the hidden-coupling risk', () => {
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'a.ts', content: 'export const a = 1;\n' },
        { path: 'b.ts', content: 'export const b = 1;\n' },
        { path: 'package.json', content: '{}\n' },
        { path: 'package-lock.json', content: '{}\n' },
      ],
      runStatus: null,
    });
    seedGroups([
      { files: ['package.json', 'package-lock.json'], times: 20 },
      { files: ['a.ts', 'b.ts'], times: 6 },
    ]);
    expect(run().status).toBe('done');
    expect(pairs()).toEqual([{ path_a: 'a.ts', path_b: 'b.ts', co_commits: 6, has_import_edge: 0 }]);
    const risks = hiddenRisks();
    expect(risks).toHaveLength(1);
    expect(risks[0].title).toContain('a.ts');
    expect(risks[0].title).toContain('b.ts');
    expect(hiddenPairsDetail()).toBe(1);
  });

  it('stores a source/test pair (Changes Together With) but does not call it hidden coupling', () => {
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'src/a.ts', content: 'export const a = 1;\n' },
        { path: 'src/a.test.ts', content: 'export const t = 1;\n' },
      ],
      runStatus: null,
    });
    seedGroups([{ files: ['src/a.ts', 'src/a.test.ts'], times: 8 }]);
    expect(run().status).toBe('done');
    expect(pairs()).toEqual([{ path_a: 'src/a.test.ts', path_b: 'src/a.ts', co_commits: 8, has_import_edge: 0 }]);
    expect(getCochangePartners(db, COMMIT_A, 'src/a.ts').partners.map((p) => p.path)).toEqual(['src/a.test.ts']);
    expect(hiddenRisks()).toEqual([]);
    expect(hiddenPairsDetail()).toBe(0);
  });
});
