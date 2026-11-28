// SCORE-002 (epic 50, FR-244): Load reporting feeds the complexity sub-score
// the lines (end_line − start_line + 1) of each band's functions, over the
// functions with no function or method ancestor (the SCORE-001 rule): a
// nested function's lines are already inside its parent's.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runTransform } from '../../../src/worker/stages/transform.js';
import { runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const FILES = [
  { path: 'src/a.js', content: 'function a() {}\n' },
  { path: 'src/big.js', content: 'function big() {}\n' },
];

describe('load reporting: complexity sub-score weighted by lines (SCORE-002)', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

  const run = () =>
    db.transaction(() => {
      runTransform({ db, commitSha: COMMIT_A });
      runLoadReporting({ db, commitSha: COMMIT_A });
    })();
  const complexity = () => db.prepare("SELECT score, detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'complexity'").get(COMMIT_A);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    db.prepare("UPDATE raw_blob SET parse_status = 'parsed'").run();
  });

  afterEach(() => t.cleanup());

  it('100 ten-line low functions and one 700-line very_high function score about 59', () => {
    for (let i = 0; i < 100; i++) {
      seedSymbol(db, { blobSha: blob('src/a.js'), kind: 'function', name: `f${i}`, startLine: i * 10 + 1, endLine: i * 10 + 10, fn: { decisionPoints: 0 } });
    }
    seedSymbol(db, { blobSha: blob('src/big.js'), kind: 'function', name: 'big', startLine: 1, endLine: 700, fn: { decisionPoints: 30 } });
    run();
    const row = complexity();
    expect(Math.round(row.score)).toBe(59);
    expect(JSON.parse(row.detail)).toMatchObject({
      functions: 101,
      low: 100,
      very_high: 1,
      lines: 1700,
      lines_by_band: { low: 1000, moderate: 0, high: 0, very_high: 700 },
    });
  });

  it('leaves out nested functions; class methods still count', () => {
    // outer (low, 20 lines) holds a very_high inner function: counted once, as outer.
    const outer = seedSymbol(db, { blobSha: blob('src/a.js'), kind: 'function', name: 'outer', startLine: 1, endLine: 20, fn: { decisionPoints: 0 } });
    seedSymbol(db, { blobSha: blob('src/a.js'), kind: 'function', name: 'inner', parentId: outer, startLine: 5, endLine: 15, fn: { decisionPoints: 30 } });
    // A class method (high, 10 lines) is not nested in a function.
    const cls = seedSymbol(db, { blobSha: blob('src/big.js'), kind: 'class', name: 'C', startLine: 1, endLine: 12 });
    seedSymbol(db, { blobSha: blob('src/big.js'), kind: 'method', name: 'm', parentId: cls, startLine: 2, endLine: 11, fn: { decisionPoints: 12 } });
    run();
    const row = complexity();
    expect(JSON.parse(row.detail)).toMatchObject({
      functions: 2,
      low: 1,
      high: 1,
      very_high: 0,
      lines: 30,
      lines_by_band: { low: 20, moderate: 0, high: 10, very_high: 0 },
    });
    expect(row.score).toBeCloseTo((100 * (20 + 0.5 * 10)) / 30, 1);
  });

  it('no functions: the complexity sub-score is not written (not analysed)', () => {
    run();
    expect(complexity()).toBeUndefined();
  });
});
