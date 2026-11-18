// The Transform stage writes metric_dead_code (CQUAL-003, FR-044) from
// raw_symbol and the resolved imports of the commit: one row per finding with
// path, symbol_id (NULL for whole-file findings), reason and
// possible_dynamic_use; nothing for generated or vendored files; replaced
// wholesale on a re-run.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage, runTransform } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const FILES = [
  { path: 'package.json', content: JSON.stringify({ name: 'fixture', main: 'src/index.js' }) },
  { path: 'src/index.js', content: "export { a } from './a';\nexport * from './star';\n" },
  { path: 'src/a.js', content: 'export function a() { return helper(); }\nexport function unusedA() {}\nfunction helper() { return 1; }\nfunction dead() {}\n' },
  { path: 'src/star.js', content: 'export function s1() {}\n' },
  { path: 'src/lazy.js', content: 'export function load() {}\n' },
  { path: 'src/app.js', content: "import { a } from './a';\nconst lazy = () => import('./lazy');\nexport function run() { return a() + lazy(); }\n" },
  { path: 'src/orphan.js', content: 'export function o() {}\n' },
  { path: 'tests/a.test.js', content: "import { a } from '../src/a';\n" },
  { path: 'dist/bundle.js', content: 'export function g() {}\nfunction h() {}\n', generated: true },
  { path: 'vendor/v.js', content: 'export function v() {}\n' },
];

/** The raw_symbol rows per file: [name, isExported, startLine]. */
const SYMBOLS = {
  'src/a.js': [['a', true, 1], ['unusedA', true, 2], ['helper', false, 3], ['dead', false, 4]],
  'src/star.js': [['s1', true, 1]],
  'src/lazy.js': [['load', true, 1]],
  'src/app.js': [['lazy', false, 2], ['run', true, 3]],
  'src/orphan.js': [['o', true, 1]],
  'dist/bundle.js': [['g', true, 1], ['h', false, 2]],
  'vendor/v.js': [['v', true, 1]],
};

/** The raw_import rows per file, as Extract files writes them. */
const IMPORTS = {
  'src/index.js': [['./a', 'static', '["a"]', 1], ['./star', 'static', null, 2]],
  'src/app.js': [['./a', 'static', '["a"]', 1], ['./lazy', 'dynamic', null, 2]],
  'tests/a.test.js': [['../src/a', 'static', '["a"]', 1]],
};

describe('transform stage: metric_dead_code', () => {
  let t;
  let db;
  const ids = {}; // 'path:name' → symbol id

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const insertImport = db.prepare('INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, ?, ?, ?)');
    for (const [p, syms] of Object.entries(SYMBOLS)) {
      const blobSha = fakeBlobSha(`${COMMIT_A}:${p}`);
      for (const [name, isExported, startLine] of syms) {
        ids[`${p}:${name}`] = seedSymbol(db, { blobSha, kind: 'function', name, isExported, startLine, fn: { lines: 1 } });
      }
    }
    for (const [p, imports] of Object.entries(IMPORTS)) {
      for (const [specifier, kind, names, line] of imports) insertImport.run(fakeBlobSha(`${COMMIT_A}:${p}`), specifier, kind, names, line);
    }
  });

  afterEach(() => t.cleanup());

  const run = () =>
    runPipeline({
      db,
      stages: [transformStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
  const findings = (commit = COMMIT_A) =>
    db
      .prepare(
        `SELECT d.commit_sha, d.path, d.symbol_id, s.name, d.reason, d.possible_dynamic_use
         FROM metric_dead_code d LEFT JOIN raw_symbol s ON s.id = d.symbol_id
         WHERE d.commit_sha = ? ORDER BY d.path, d.reason, d.symbol_id`,
      )
      .all(commit);

  it('writes one row per finding with path, symbol_id, reason and possible_dynamic_use', () => {
    expect(run().status).toBe('done');
    const rows = findings();
    expect(rows.map((r) => [r.path, r.reason, r.name, r.possible_dynamic_use])).toEqual([
      ['src/a.js', 'unreferenced_export', 'unusedA', 0],
      ['src/a.js', 'unused_private', 'dead', 0],
      ['src/app.js', 'unimported_file', null, 0],
      ['src/app.js', 'unreferenced_export', 'run', 0],
      ['src/lazy.js', 'unreferenced_export', 'load', 1],
      ['src/orphan.js', 'unimported_file', null, 0],
      ['src/orphan.js', 'unreferenced_export', 'o', 0],
      ['src/star.js', 'unreferenced_export', 's1', 1],
    ]);
    expect(rows.find((r) => r.name === 'unusedA').symbol_id).toBe(ids['src/a.js:unusedA']);
    expect(rows.find((r) => r.name === 'dead').symbol_id).toBe(ids['src/a.js:dead']);
    expect(rows.filter((r) => r.reason === 'unimported_file').every((r) => r.symbol_id === null)).toBe(true);
    for (const r of rows) expect(r.commit_sha).toBe(COMMIT_A);
  });

  it('produces no findings for generated and vendored files, test files or the package.json entry', () => {
    run();
    const paths = new Set(findings().map((r) => r.path));
    for (const p of ['dist/bundle.js', 'vendor/v.js', 'tests/a.test.js', 'src/index.js', 'package.json']) expect(paths.has(p), p).toBe(false);
  });

  it('replaces the commit’s rows on a re-run and counts them in rows written', () => {
    const first = run();
    const before = findings();
    const second = run();
    expect(findings()).toEqual(before);
    expect(db.prepare('SELECT count(*) AS n FROM metric_dead_code').get().n).toBe(8);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
    const withoutDeadCode = db.transaction(() => {
      db.prepare('DELETE FROM metric_dead_code').run();
      return runTransform({ db, commitSha: COMMIT_A });
    })();
    expect(withoutDeadCode).toBe(first.stages[0].rowsWritten);
  });

  it('only writes findings for the analysed commit', () => {
    seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'other.js', content: 'export function q() {}\n' }], runStatus: null });
    seedSymbol(db, { blobSha: fakeBlobSha(`${COMMIT_B}:other.js`), kind: 'function', name: 'q', isExported: true });
    run();
    expect(findings(COMMIT_B)).toEqual([]);
    expect(findings().some((r) => r.path === 'other.js')).toBe(false);
  });
});
