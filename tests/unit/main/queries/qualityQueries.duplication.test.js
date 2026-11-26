// getDuplication load performance (CQPERF-001, epic 24 NFR-047; DUPACC-005).
// Opening the Duplication tab reads stored, already-verified groups: it never
// reads or retokenizes source text (source availability is an index lookup),
// results are reused until the data changes, and the default page of a large
// analysis answers within the 400 ms budget.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as quality from '../../../../src/main/queries/qualityQueries.js';
import { getDuplication, invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

const { DEFAULT_QUALITY_LIMIT, MAX_QUALITY_LIMIT } = quality;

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

function seedLarge(db, { files: FILE_COUNT, clusters: CLUSTERS }) {
  const body = (k) => Array.from({ length: 300 }, (_, n) => `  const v${k}_${n} = items[${n}].price * ${n % 7} + offset; // ${n}`);
  const files = Array.from({ length: FILE_COUNT }, (_, k) => ({ path: `src/m${k % 30}/file${k}.js`, content: `${body(k).join('\n')}\n` }));
  seedCommit(db, { commitSha: COMMIT_A, files, runStatus: null });
  db.prepare("UPDATE raw_blob SET parse_status = 'parsed'").run();
  db.prepare(`INSERT INTO metric_duplication_analysis
    (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
    VALUES (?, ?, 'complete', ?, ?, 0, ?, ?, NULL)`).run(COMMIT_A, DUPLICATION_VERSION, CLUSTERS * 3, CLUSTERS * 2, FILE_COUNT, FILE_COUNT * 300);
  const c = db.prepare(`INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const i = db.prepare(`INSERT INTO metric_duplication_instance
    (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const e = db.prepare(`INSERT INTO metric_duplication_evidence
    (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob,
     anchor_start, member_start, shared_tokens, match_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  db.transaction(() => {
    for (let k = 0; k < CLUSTERS; k++) {
      const n = 2 + (k % 4);
      const len = 6 + (k % 30);
      const shared = 50 + (k % 40);
      c.run(COMMIT_A, k + 1, DUPLICATION_VERSION, shared, len, n);
      const paths = [];
      for (let j = 0; j < n; j++) {
        // Hot files: most instances fall in a few hundred files, as on a real repo.
        const f = (k * 7 + j * 131) % (j === 0 ? Math.min(300, FILE_COUNT) : FILE_COUNT);
        const s = 1 + ((k * 13 + j * 29) % 260);
        const token = k * 10_000 + j * 1000;
        paths.push([files[f].path, token]);
        i.run(COMMIT_A, k + 1, files[f].path, s, s + len - 1, token, token + shared, token, token + shared * 3);
      }
      const [anchor, ...members] = paths;
      members.forEach(([p, token], m) => e.run(COMMIT_A, k + 1, m + 1, DUPLICATION_VERSION, anchor[0], p,
        fakeBlobSha(`${COMMIT_A}:${anchor[0]}`), fakeBlobSha(`${COMMIT_A}:${p}`), anchor[1], token, shared, m % 3 ? 'structural' : 'exact'));
    }
  })();
  return files;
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
