// Duplication detection budget (CQUAL-002, NFR-012 / NFR-006): on a synthetic
// repo of about 100k lines the hash-indexed clustering plus the stage's writes
// must stay a small slice of the two-minute Extract files + Transform budget.
// Fingerprints are synthesised directly (parsing is Extract files' budget, not
// this step's); the density matches the real winnowing rate.
import { describe, it, expect } from 'vitest';
import { loadDuplication, MIN_DUPLICATE_LINES } from '../../../../src/worker/transform/duplication.js';
import { runTransform } from '../../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

/** NFR-006 gives Extract files + Transform 120 s; duplication may use this much of it. */
const DUPLICATION_BUDGET_MS = 15_000;

const FILE_COUNT = 2_000;
const LINES_PER_FILE = 50; // 100k lines
const WINDOW_LINES = 5;
const FINGERPRINT_EVERY_LINES = 2; // ≈ the 2 / (w + 1) winnowing density at ~8 tokens per line
const TEMPLATE_COUNT = 20; // 10% of files are copies of one of these
const COPIES_PER_TEMPLATE = 10;

/** Deterministic pseudo-random hashes (a small LCG) so the test never flakes. */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % 2147483647;
  };
}

describe('duplication · ~100k-line synthetic repo', () => {
  it(`clusters within ${DUPLICATION_BUDGET_MS} ms using the hash index`, () => {
    const t = makeTempDb();
    try {
      const rng = makeRng(42);
      const templates = Array.from({ length: TEMPLATE_COUNT }, () =>
        Array.from({ length: LINES_PER_FILE / FINGERPRINT_EVERY_LINES }, () => rng()),
      );
      const files = [];
      const hashesOf = new Map();
      for (let i = 0; i < FILE_COUNT; i++) {
        const p = `src/m${String(Math.floor(i / 100)).padStart(2, '0')}/f${String(i).padStart(4, '0')}.js`;
        files.push({ path: p, lines: LINES_PER_FILE, language: 'javascript' });
        const copyOf = i < TEMPLATE_COUNT * COPIES_PER_TEMPLATE ? templates[i % TEMPLATE_COUNT] : null;
        hashesOf.set(p, copyOf ?? Array.from({ length: LINES_PER_FILE / FINGERPRINT_EVERY_LINES }, () => rng()));
      }
      seedCommit(t.db, { commitSha: COMMIT_A, files, runStatus: null });
      const ins = t.db.prepare('INSERT OR IGNORE INTO raw_fingerprint (blob_sha, hash, start_line, end_line) VALUES (?, ?, ?, ?)');
      let fingerprintRows = 0;
      t.db.transaction(() => {
        for (const [p, hashes] of hashesOf) {
          const sha = fakeBlobSha(`${COMMIT_A}:${p}`);
          hashes.forEach((h, k) => {
            const start = 1 + k * FINGERPRINT_EVERY_LINES;
            fingerprintRows += ins.run(sha, h, start, Math.min(start + WINDOW_LINES - 1, LINES_PER_FILE)).changes;
          });
        }
      })();
      expect(fingerprintRows).toBeGreaterThan(40_000);

      const t0 = performance.now();
      const clusters = loadDuplication(t.db, { commitSha: COMMIT_A });
      const clusterMs = performance.now() - t0;

      const t1 = performance.now();
      t.db.transaction(() => runTransform({ db: t.db, commitSha: COMMIT_A }))();
      const stageMs = performance.now() - t1;

      // eslint-disable-next-line no-console
      console.log(`duplication: ${fingerprintRows} fingerprints, ${clusters.length} clusters, cluster ${clusterMs.toFixed(0)} ms, whole Transform ${stageMs.toFixed(0)} ms`);

      expect(clusters).toHaveLength(TEMPLATE_COUNT);
      for (const c of clusters) {
        expect(c.instanceCount).toBe(COPIES_PER_TEMPLATE);
        expect(c.lineCount).toBe(LINES_PER_FILE);
        expect(c.lineCount).toBeGreaterThanOrEqual(MIN_DUPLICATE_LINES);
      }
      expect(t.db.prepare('SELECT count(*) AS n FROM metric_duplication_instance WHERE commit_sha = ?').get(COMMIT_A).n).toBe(
        TEMPLATE_COUNT * COPIES_PER_TEMPLATE,
      );
      expect(clusterMs).toBeLessThan(DUPLICATION_BUDGET_MS);
      expect(stageMs).toBeLessThan(DUPLICATION_BUDGET_MS);
    } finally {
      t.cleanup();
    }
  });
});
