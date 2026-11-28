// getDuplication load performance (CQPERF-001, epic 24 NFR-047; DUPACC-005).
// Opening the Duplication tab reads stored, already-verified groups: it never
// reads or retokenizes source text (source availability is an index lookup),
// and results are reused until the data changes. The 400 ms budget on a large
// analysis is timed in qualityQueries.duplication.perf.test.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as quality from '../../../../src/main/queries/qualityQueries.js';
import { getDuplication, invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { makeTempDb, COMMIT_A } from './seedInsightDb.js';
import { seedLarge } from './seedLargeDuplication.js';

/** Counts statement executions that read raw_blob_content.content and that list groups. */
function spyOnReads(db) {
  const original = db.prepare;
  const spy = { contentReads: 0, groupQueries: 0 };
  db.prepare = function prepare(sql, ...rest) {
    const stmt = original.call(this, sql, ...rest);
    const content = /SELECT\s+content\s+FROM\s+raw_blob_content/i.test(sql);
    const groups = /FROM\s+metric_duplication_cluster/i.test(sql);
    if (content || groups) {
      for (const m of ['get', 'all', 'iterate']) {
        const fn = stmt[m].bind(stmt);
        stmt[m] = (...args) => {
          if (content) spy.contentReads++;
          if (groups) spy.groupQueries++;
          return fn(...args);
        };
      }
    }
    return stmt;
  };
  return { spy, restore: () => (db.prepare = original) };
}

describe('getDuplication (CQPERF-001 load performance, DUPACC-005)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
  });
  afterEach(() => t.cleanup());

  it('is the function qualityQueries exports, and no Dice/token helper is left', () => {
    expect(quality.getDuplication).toBe(getDuplication);
    expect(quality.tokenSimilarity).toBeUndefined();
    expect(quality.codeTokens).toBeUndefined();
  });

  it('never reads source text to answer, and reuses results until the data changes', () => {
    seedLarge(db, { files: 40, clusters: 30 });
    const { spy, restore } = spyOnReads(db);
    try {
      const first = getDuplication(db, COMMIT_A);
      expect(first.total).toBe(30);
      expect(spy.contentReads).toBe(0);
      const queries = spy.groupQueries;
      expect(getDuplication(db, COMMIT_A)).toBe(first);
      expect(spy.groupQueries).toBe(queries);
      // A different limit is a different cached answer.
      expect(getDuplication(db, COMMIT_A, { limit: 3 }).returned).toBe(3);
      // A write (a reanalysis) refreshes the answer.
      db.prepare('DELETE FROM metric_duplication_cluster WHERE cluster_id = 1').run();
      expect(getDuplication(db, COMMIT_A).total).toBe(29);
      expect(spy.contentReads).toBe(0);
    } finally {
      restore();
    }
  });
});
