// The Transform stage's module graph (MODST-003, FR-036) against a seeded
// insight.db: metric_module, metric_module_edge and metric_cycle from the
// resolved import edges, with and without history/blame, idempotent on re-run.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { MODULE_BUS_FACTOR_UNKNOWN } from '../../../src/worker/transform/modules.js';
import { makeTempDb, seedCommit, seedHistory, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const H1 = '1'.repeat(40);

// src/a → src/b → src/c → src/a is a cycle; src/a → lib/x → lib/y is a chain.
const FILES = [
  { path: 'README.md', content: '# readme\n' },
  { path: 'src/a/one.js', content: "import './two';\nimport '../b/x';\n" },
  { path: 'src/a/two.js', content: "import '../../lib/x/i';\n" },
  { path: 'src/b/x.js', content: "import '../c/z';\n" },
  { path: 'src/c/z.js', content: "import '../a/two';\n" },
  { path: 'lib/x/i.js', content: "import '../y/i';\n" },
  { path: 'lib/y/i.js', content: 'export const y = 1;\n' },
];

const IMPORTS = {
  'src/a/one.js': ['./two', '../b/x'],
  'src/a/two.js': ['../../lib/x/i'],
  'src/b/x.js': ['../c/z'],
  'src/c/z.js': ['../a/two'],
  'lib/x/i.js': ['../y/i'],
};

describe('transform stage · module graph', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const ins = db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, 'static', NULL, ?)");
    for (const [p, specs] of Object.entries(IMPORTS)) specs.forEach((s, i) => ins.run(blob(p), s, i + 1));
  });
  afterEach(() => t.cleanup());

  const run = () =>
    runPipeline({
      db,
      stages: [transformStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
  const modules = () => db.prepare('SELECT * FROM metric_module WHERE commit_sha = ? ORDER BY module_path').all(COMMIT_A);
  const moduleEdges = () =>
    db
      .prepare('SELECT from_module, to_module, import_count, in_cycle FROM metric_module_edge WHERE commit_sha = ? ORDER BY from_module, to_module')
      .all(COMMIT_A)
      .map((r) => [r.from_module, r.to_module, r.import_count, r.in_cycle]);
  const cycles = () => db.prepare('SELECT cycle_id, module_count, edge_count FROM metric_cycle WHERE commit_sha = ? ORDER BY cycle_id').all(COMMIT_A);

  it('writes metric_module, metric_module_edge and metric_cycle without history or blame', () => {
    expect(run().status).toBe('done');
    const rows = Object.fromEntries(modules().map((m) => [m.module_path, m]));
    expect(Object.keys(rows)).toEqual(['.', 'lib/x', 'lib/y', 'src/a', 'src/b', 'src/c']);
    expect(rows['src/a']).toMatchObject({ file_count: 2, fan_in: 1, fan_out: 2, cycle_id: 1, bus_factor: MODULE_BUS_FACTOR_UNKNOWN });
    expect(rows['src/a'].instability).toBeCloseTo(2 / 3, 10);
    expect(rows['lib/y']).toMatchObject({ fan_in: 1, fan_out: 0, instability: 0, cycle_id: null });
    expect(rows['.']).toMatchObject({ file_count: 1, fan_in: 0, fan_out: 0, instability: null, cycle_id: null });
    // Every analysed file at HEAD is in exactly one module.
    const fileCount = db.prepare('SELECT count(*) AS n FROM metric_file WHERE commit_sha = ?').get(COMMIT_A).n;
    expect(modules().reduce((s, m) => s + m.file_count, 0)).toBe(fileCount);
    expect(moduleEdges()).toEqual([
      ['lib/x', 'lib/y', 1, 0],
      ['src/a', 'lib/x', 1, 0],
      ['src/a', 'src/b', 1, 1],
      ['src/b', 'src/c', 1, 1],
      ['src/c', 'src/a', 1, 1],
    ]);
    expect(cycles()).toEqual([{ cycle_id: 1, module_count: 3, edge_count: 3 }]);
  });

  it('derives module bus_factor from blame ownership when history is available', () => {
    seedHistory(db, [
      {
        sha: H1,
        committedAt: 1000,
        author: 'Ann',
        email: 'ann@example.com',
        subject: 'add',
        files: FILES.map((f) => ({ path: f.path, changeType: 'A' })),
      },
      { sha: COMMIT_A, parents: [H1], committedAt: 2000, author: 'Bob', email: 'bob@example.com', subject: 'edit', files: [{ path: 'src/a/two.js' }] },
    ]);
    const range = db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)');
    range.run(blob('src/a/one.js'), 'src/a/one.js', 1, 2, H1); // Ann 2
    range.run(blob('src/a/two.js'), 'src/a/two.js', 1, 1, COMMIT_A); // Bob 1
    range.run(blob('src/b/x.js'), 'src/b/x.js', 1, 1, COMMIT_A); // Bob 1
    expect(run().status).toBe('done');
    const rows = Object.fromEntries(modules().map((m) => [m.module_path, m]));
    expect(rows['src/a'].bus_factor).toBe(1);
    expect(rows['src/b'].bus_factor).toBe(1);
    expect(rows['src/c'].bus_factor).toBe(MODULE_BUS_FACTOR_UNKNOWN); // not blamed
  });

  it('stores test_only = 0 on production module edges (STRAC-002)', () => {
    expect(run().status).toBe('done');
    const flags = db.prepare('SELECT DISTINCT test_only FROM metric_module_edge WHERE commit_sha = ?').pluck().all(COMMIT_A);
    expect(flags).toEqual([0]);
  });

  it('re-running replaces rather than duplicates module rows', () => {
    const first = run();
    const snapshot = () => ({ m: modules(), e: moduleEdges(), c: cycles() });
    const before = snapshot();
    const second = run();
    expect(snapshot()).toEqual(before);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});

// STRAC-002 (epic 48 FR-235): packages whose source files do not import each
// other, but whose tests do, have no module cycle; both edges are test-only.
describe('transform stage · test-only module edges', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const TEST_FILES = [
    { path: 'packages/a/src/index.js', content: 'export const a = 1;\n' },
    { path: 'packages/a/__tests__/x.test.js', content: "import '../../b/src/index';\n" },
    { path: 'packages/b/src/index.js', content: 'export const b = 1;\n' },
    { path: 'packages/b/__tests__/y.js', content: "import '../../a/src/index';\n" },
  ];

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: TEST_FILES, runStatus: null });
    const ins = db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, 'static', NULL, 1)");
    ins.run(blob('packages/a/__tests__/x.test.js'), '../../b/src/index');
    ins.run(blob('packages/b/__tests__/y.js'), '../../a/src/index');
  });
  afterEach(() => t.cleanup());

  it('writes no cycle and stores both edges with test_only = 1', () => {
    const result = runPipeline({
      db,
      stages: [transformStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
    expect(result.status).toBe('done');
    expect(
      db.prepare('SELECT from_module, to_module, in_cycle, test_only FROM metric_module_edge WHERE commit_sha = ? ORDER BY from_module').all(COMMIT_A),
    ).toEqual([
      { from_module: 'packages/a', to_module: 'packages/b', in_cycle: 0, test_only: 1 },
      { from_module: 'packages/b', to_module: 'packages/a', in_cycle: 0, test_only: 1 },
    ]);
    expect(db.prepare('SELECT count(*) AS n FROM metric_cycle WHERE commit_sha = ?').get(COMMIT_A).n).toBe(0);
    const mods = db.prepare('SELECT module_path, fan_in, fan_out, instability, cycle_id FROM metric_module WHERE commit_sha = ? ORDER BY module_path').all(COMMIT_A);
    expect(mods).toEqual([
      { module_path: 'packages/a', fan_in: 0, fan_out: 0, instability: null, cycle_id: null },
      { module_path: 'packages/b', fan_in: 0, fan_out: 0, instability: null, cycle_id: null },
    ]);
  });
});
