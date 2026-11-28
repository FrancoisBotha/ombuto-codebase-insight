// SCORE-001 (epic 50, FR-243): metric_file.complexity_sum and function_count
// count only functions with no function or method ancestor, so a nested
// function's decisions (already inside its parent's cyclomatic) are counted
// once. complexity_max and metric_function stay inclusive.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runTransform } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const FILES = [
  { path: 'src/outer.js', content: 'function outer() {}\n' },
  { path: 'src/cls.js', content: 'class C {}\n' },
  { path: 'src/deep.js', content: 'function deep() {}\n' },
  { path: 'src/callback.js', content: 'app.get(() => {});\n' },
];

describe('transform: file complexity over non-nested functions (SCORE-001)', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

  /** Adds a raw_symbol (optionally under a parent); returns its id. */
  const addSymbol = (path, { kind, name, parentId = null }) =>
    Number(
      db
        .prepare(
          'INSERT INTO raw_symbol (blob_sha, parent_id, kind, name, qualified_name, start_line, end_line) VALUES (?, ?, ?, ?, ?, 1, 2)',
        )
        .run(blob(path), parentId, kind, name, name).lastInsertRowid,
    );

  /** Adds a function-like symbol plus its raw_function row with the given cyclomatic. */
  const addFunction = (path, { kind = 'function', name, cyclomatic, parentId = null }) => {
    const id = addSymbol(path, { kind, name, parentId });
    db.prepare(
      `INSERT INTO raw_function (symbol_id, blob_sha, param_count, line_count, decision_points, max_nesting, nesting_weight, cognitive)
       VALUES (?, ?, 0, 2, ?, 0, 0, 0)`,
    ).run(id, blob(path), cyclomatic - 1);
    return id;
  };

  const fileRow = (path) =>
    db
      .prepare('SELECT function_count, complexity_sum, complexity_max FROM metric_file WHERE commit_sha = ? AND path = ?')
      .get(COMMIT_A, path);
  const cyclomaticOf = (name) =>
    db.prepare('SELECT m.cyclomatic FROM metric_function m JOIN raw_symbol s ON s.id = m.symbol_id WHERE s.name = ?').get(name)
      ?.cyclomatic;
  const transform = () => db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    db.prepare("UPDATE raw_blob SET parse_status = 'parsed'").run();

    // Outer function (10) containing two named inner functions (3 and 2).
    const outer = addFunction('src/outer.js', { name: 'outer', cyclomatic: 10 });
    addFunction('src/outer.js', { name: 'innerA', cyclomatic: 3, parentId: outer });
    addFunction('src/outer.js', { name: 'innerB', cyclomatic: 2, parentId: outer });

    // Class with two methods (4 and 6); the second holds a named inner function.
    const cls = addSymbol('src/cls.js', { kind: 'class', name: 'C' });
    addFunction('src/cls.js', { kind: 'method', name: 'm1', cyclomatic: 4, parentId: cls });
    const m2 = addFunction('src/cls.js', { kind: 'method', name: 'm2', cyclomatic: 6, parentId: cls });
    addFunction('src/cls.js', { name: 'helper', cyclomatic: 3, parentId: m2 });

    // A function nested under a function through an intermediate non-function symbol.
    const deep = addFunction('src/deep.js', { name: 'deep', cyclomatic: 5 });
    const holder = addSymbol('src/deep.js', { kind: 'variable', name: 'handlers', parentId: deep });
    addFunction('src/deep.js', { name: 'onClick', cyclomatic: 4, parentId: holder });

    // A top-level named callback (no ancestor) still counts.
    addFunction('src/callback.js', { name: 'handler', cyclomatic: 2 });
  });

  afterEach(() => t.cleanup());

  it('outer function of 10 with inner functions of 3 and 2: sum 10, count 1, max 10', () => {
    transform();
    expect(fileRow('src/outer.js')).toEqual({ function_count: 1, complexity_sum: 10, complexity_max: 10 });
  });

  it('class with methods of 4 and 6: sum 10, count 2; a method with a named inner function counts once', () => {
    transform();
    expect(fileRow('src/cls.js')).toEqual({ function_count: 2, complexity_sum: 10, complexity_max: 6 });
  });

  it('follows parent_id through intermediate non-function symbols', () => {
    transform();
    expect(fileRow('src/deep.js')).toEqual({ function_count: 1, complexity_sum: 5, complexity_max: 5 });
  });

  it('counts a top-level callback function', () => {
    transform();
    expect(fileRow('src/callback.js')).toEqual({ function_count: 1, complexity_sum: 2, complexity_max: 2 });
  });

  it('complexity_max still considers nested functions', () => {
    db.prepare("UPDATE raw_function SET decision_points = 19 WHERE symbol_id = (SELECT id FROM raw_symbol WHERE name = 'innerA')").run();
    transform();
    expect(fileRow('src/outer.js')).toEqual({ function_count: 1, complexity_sum: 10, complexity_max: 20 });
  });

  it('keeps one metric_function row per function, nested ones included, with their own values', () => {
    transform();
    expect(db.prepare('SELECT count(*) AS n FROM metric_function').get().n).toBe(9);
    expect([cyclomaticOf('outer'), cyclomaticOf('innerA'), cyclomaticOf('innerB')]).toEqual([10, 3, 2]);
    expect([cyclomaticOf('m1'), cyclomaticOf('m2'), cyclomaticOf('helper')]).toEqual([4, 6, 3]);
    expect(cyclomaticOf('onClick')).toBe(4);
  });
});
