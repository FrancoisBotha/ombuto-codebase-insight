// getDuplication wall-clock budget (CQPERF-001, epic 24 NFR-047). It runs in the
// perf lane, after the unit files and one file at a time, so parallel test files
// cannot push the timing past its budget (MODST-009). The functional checks are in
// qualityQueries.duplication.test.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as quality from '../../../../src/main/queries/qualityQueries.js';
import { getDuplication, invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { makeTempDb, COMMIT_A } from './seedInsightDb.js';
import { seedLarge } from './seedLargeDuplication.js';

const { DEFAULT_QUALITY_LIMIT, MAX_QUALITY_LIMIT } = quality;

describe('getDuplication load performance (CQPERF-001, NFR-047)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
  });
  afterEach(() => t.cleanup());

  it('answers within the NFR-047 400 ms budget on ~3,000 files and 1,500 groups (default limit 500)', () => {
    seedLarge(db, { files: 3000, clusters: 1500 });
    let result;
    let best = Infinity;
    // Best of three uncached runs keeps a loaded machine from failing the budget (MODST-009).
    for (let run = 0; run < 3; run++) {
      invalidateDuplicationCaches();
      const t0 = performance.now();
      result = getDuplication(db, COMMIT_A);
      best = Math.min(best, performance.now() - t0);
    }
    expect(result).toMatchObject({ total: 1500, returned: DEFAULT_QUALITY_LIMIT, capped: true, limit: DEFAULT_QUALITY_LIMIT, maxLimit: MAX_QUALITY_LIMIT });
    expect(result.clusters).toHaveLength(DEFAULT_QUALITY_LIMIT);
    for (const c of result.clusters) expect(['exact', 'structural']).toContain(c.kind);
    expect(best).toBeLessThan(400);
  }, 60_000);
});
