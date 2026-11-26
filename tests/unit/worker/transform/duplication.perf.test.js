// Duplication detection budget (CQUAL-002, NFR-012 / NFR-006): on a synthetic
// repo of about 100k lines the hash-indexed clustering plus the stage's writes
// must stay a small slice of the two-minute Extract files + Transform budget.
// Fingerprints are synthesised directly (parsing is Extract files' budget, not
// this step's); the density matches the real winnowing rate.
import { describe, it, expect } from 'vitest';
import { loadDuplication } from '../../../../src/worker/transform/duplication.js';
import { createEvidenceStore } from '../../../../src/worker/transform/verifyDuplication.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { runTransform } from '../../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

/** NFR-006 gives Extract files + Transform 120 s; duplication may use this much of it. */
const DUPLICATION_BUDGET_MS = 15_000;

const FILE_COUNT = 2_000;
const LINES_PER_FILE = 50; // 100k lines
const TOKENS_PER_LINE = 8;
const TOKENS_PER_FILE = LINES_PER_FILE * TOKENS_PER_LINE;
const WINDOW_TOKENS = 30;
const FINGERPRINT_EVERY_TOKENS = 16; // ≈ the 2 / (w + 1) winnowing density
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

/** Window starts covering every token of a file, the last one flush with the end. */
const STARTS = [];
for (let s = 0; s + WINDOW_TOKENS < TOKENS_PER_FILE; s += FINGERPRINT_EVERY_TOKENS) STARTS.push(s);
STARTS.push(TOKENS_PER_FILE - WINDOW_TOKENS);

const tokensOf = (template) => Array.from({ length: TOKENS_PER_FILE }, (_, i) => ({
  tokenIndex: i, kind: 'syntax', text: `t${template}_${i}`, syntaxContext: '[]',
  startOffset: i * 4, endOffset: i * 4 + 3,
  startLine: 1 + Math.floor(i / TOKENS_PER_LINE), endLine: 1 + Math.floor(i / TOKENS_PER_LINE) }));

describe('duplication · ~100k-line synthetic repo', () => {
  it(`verifies and groups within ${DUPLICATION_BUDGET_MS} ms using the hash index`, () => {
    const t = makeTempDb();
    try {
      const rng = makeRng(42);
      const templateHashes = Array.from({ length: TEMPLATE_COUNT }, () => STARTS.map(() => rng()));
      const files = [];
      const hashesOf = new Map();
      const templateOf = new Map();
      for (let i = 0; i < FILE_COUNT; i++) {
        const p = `src/m${String(Math.floor(i / 100)).padStart(2, '0')}/f${String(i).padStart(4, '0')}.js`;
        files.push({ path: p, lines: LINES_PER_FILE, language: 'javascript' });
        const copy = i < TEMPLATE_COUNT * COPIES_PER_TEMPLATE;
        if (copy) templateOf.set(p, i % TEMPLATE_COUNT);
        hashesOf.set(p, copy ? templateHashes[i % TEMPLATE_COUNT] : STARTS.map(() => rng()));
      }
      seedCommit(t.db, { commitSha: COMMIT_A, files, runStatus: null });
      t.db.prepare("UPDATE raw_blob SET parse_status = 'parsed'").run();
      const ins = t.db.prepare(`INSERT OR IGNORE INTO raw_fingerprint
        (blob_sha, hash, start_line, end_line, start_token, end_token, algorithm_version) VALUES (?, ?, ?, ?, ?, ?, ?)`);
      const store = createEvidenceStore(t.db);
      let fingerprintRows = 0;
      t.db.transaction(() => {
        for (const [p, hashes] of hashesOf) {
          const sha = fakeBlobSha(`${COMMIT_A}:${p}`);
          // Unique files' hashes never repeat, so their tokens are never read; store only the copies'.
          if (templateOf.has(p)) store.write(sha, { status: 'parsed', duplicationTokens: tokensOf(templateOf.get(p)) });
          hashes.forEach((h, k) => {
            const s = STARTS[k];
            const e = s + WINDOW_TOKENS;
            fingerprintRows += ins.run(sha, h, 1 + Math.floor(s / TOKENS_PER_LINE), 1 + Math.floor((e - 1) / TOKENS_PER_LINE),
              s, e, DUPLICATION_VERSION).changes;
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
        expect(c.sharedTokens).toBe(TOKENS_PER_FILE);
        expect(c.lineCount).toBe(LINES_PER_FILE);
      }
      expect(t.db.prepare('SELECT count(*) AS n FROM metric_duplication_instance WHERE commit_sha = ?').get(COMMIT_A).n).toBe(
        TEMPLATE_COUNT * COPIES_PER_TEMPLATE,
      );
      expect(t.db.prepare('SELECT status FROM metric_duplication_analysis WHERE commit_sha = ?').get(COMMIT_A).status).toBe('complete');
      expect(clusterMs).toBeLessThan(DUPLICATION_BUDGET_MS);
      expect(stageMs).toBeLessThan(DUPLICATION_BUDGET_MS);
    } finally {
      t.cleanup();
    }
  });
});
