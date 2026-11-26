// Duplication grouping on parsed source (CQUAL-002, DUPACC-004, FR-043, NFR-012).
// The fixture block parses real source with the real token pipeline (exact
// copy, renamed identifiers with changed literals, a three-way group, a
// non-duplicate, a comment/formatting variant); the last block checks the SQL
// uses ix_raw_fingerprint_hash and that loadDuplication reads stored evidence.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DUPLICATE_FINGERPRINTS_SQL,
  clusterFingerprints,
  loadDuplication,
  loadDuplicationAnalysis,
} from '../../../../src/worker/transform/duplication.js';
import { MIN_MATCHED_TOKENS } from '../../../../src/shared/duplication/contract.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { createEvidenceStore } from '../../../../src/worker/transform/verifyDuplication.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/duplication');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript'] });
});

/** In-memory candidate rows carrying their own token evidence, as the evidence store would supply. */
function rowsOf(files) {
  return files.flatMap(({ path: p, text, blobSha = p }) => {
    const r = parseSource({ language: 'javascript', text, grammars });
    expect(r.status, r.error ?? '').toBe('parsed');
    return r.evidenceFingerprints.map(f => ({ path: p, blobSha, language: 'javascript', hash: f.hash,
      algorithmVersion: f.algorithmVersion, startToken: f.startToken, endToken: f.endToken, startLine: f.startLine,
      endLine: f.endLine, tokens: r.duplicationTokens.slice(f.startToken, f.endToken) }));
  });
}
const fixture = (name) => ({ path: `src/${name}.js`, text: read(`${name}.js`) });

describe('legacy candidates', () => {
  it('does not promote line-only hash matches (the A-B/B-C audit rows) to verified groups', () => {
    expect(clusterFingerprints([
      { path: 'a', hash: 1, startLine: 1, endLine: 10 },
      { path: 'b', hash: 1, startLine: 1, endLine: 10 },
      { path: 'b', hash: 2, startLine: 6, endLine: 15 },
      { path: 'c', hash: 2, startLine: 1, endLine: 10 },
    ])).toEqual([]);
  });
});

describe('clusterFingerprints · parsed fixtures (javascript)', () => {
  it('an exact duplicate: one exact group with an instance in each file', () => {
    const clusters = clusterFingerprints(rowsOf([fixture('base'), fixture('exact')]));
    expect(clusters).toHaveLength(1);
    const [c] = clusters;
    expect(c.instances.map(i => i.path)).toEqual(['src/base.js', 'src/exact.js']);
    expect(c.sharedTokens).toBeGreaterThanOrEqual(MIN_MATCHED_TOKENS);
    expect(c.evidence.map(e => e.matchKind)).toEqual(['exact']);
    // The function body is lines 4-22; the region must not start in the header comment.
    for (const i of c.instances) {
      expect(i.startLine).toBeGreaterThanOrEqual(4);
      expect(i.endLine).toBeLessThanOrEqual(24);
    }
  });

  it('renamed identifiers and changed literals group with the original, never as exact', () => {
    const [c, ...rest] = clusterFingerprints(rowsOf([fixture('base'), fixture('renamed')]));
    expect(rest).toEqual([]);
    expect(c.instances.map(i => i.path)).toEqual(['src/base.js', 'src/renamed.js']);
    expect(c.evidence[0].matchKind).toBe('changed_literal');
    expect(c.evidence[0].identifierMap.orders).toBe('invoices');
  });

  it('a three-way group: one verified common region, three instances', () => {
    const clusters = clusterFingerprints(rowsOf(['base', 'exact', 'renamed', 'unique'].map(fixture)));
    const three = clusters.filter(c => c.instanceCount === 3);
    expect(three).toHaveLength(1);
    expect(three[0].instances.map(i => i.path)).toEqual(['src/base.js', 'src/exact.js', 'src/renamed.js']);
    expect(three[0].evidence).toHaveLength(2);
    for (const c of clusters) expect(c.instances.map(i => i.path)).not.toContain('src/unique.js');
  });

  it('a non-duplicate: no group', () => {
    expect(clusterFingerprints(rowsOf([fixture('base'), fixture('unique')]))).toEqual([]);
    expect(clusterFingerprints(rowsOf([fixture('unique')]))).toEqual([]);
  });

  it('comments, blank lines and reformatting change line spans but not the shared token size', () => {
    const base = read('base.js');
    const noisy = base
      .replace('  for (const order of orders) {', '  // a long explanatory comment\n  //\n  // spanning many lines\n\n\n  for (const order of orders)\n  {')
      .replace('      totals.gross += amount;', '      /* block\n         comment */\n      totals.gross   +=   amount;');
    const [plain] = clusterFingerprints(rowsOf([fixture('base'), { path: 'src/copy.js', text: base }]));
    const [c] = clusterFingerprints(rowsOf([fixture('base'), { path: 'src/noisy.js', text: noisy }]));
    expect(c.sharedTokens).toBe(plain.sharedTokens);
    expect(c.evidence[0].matchKind).toBe('exact');
    const [b, n] = c.instances;
    expect(n.endLine - n.startLine).toBeGreaterThan(b.endLine - b.startLine);
  });
});

describe('loadDuplication · hash-index lookup', () => {
  it('finds duplicated fingerprints through ix_raw_fingerprint_hash, not by comparing files pairwise', () => {
    const t = makeTempDb();
    try {
      const plan = t.db.prepare(`EXPLAIN QUERY PLAN ${DUPLICATE_FINGERPRINTS_SQL}`).all(COMMIT_A).map(r => r.detail).join('\n');
      expect(plan).toMatch(/SEARCH f USING INDEX ix_raw_fingerprint_hash \(hash=\?\)/);
    } finally {
      t.cleanup();
    }
  });

  it('reads stored evidence and expands a blob shared by two paths into two instances', () => {
    const t = makeTempDb();
    try {
      const shared = fakeBlobSha('shared');
      const source = read('base.js');
      seedCommit(t.db, { commitSha: COMMIT_A, runStatus: null, files: [
        { path: 'src/one.js', content: source, sha: shared },
        { path: 'src/two.js', content: source, sha: shared },
      ] });
      t.db.prepare("UPDATE raw_blob SET parse_status = 'parsed'").run();
      const parsed = parseSource({ language: 'javascript', text: source, grammars });
      createEvidenceStore(t.db).write(shared, parsed);
      const ins = t.db.prepare('INSERT INTO raw_fingerprint (blob_sha, hash, start_line, end_line, start_token, end_token, algorithm_version) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const f of parsed.evidenceFingerprints) ins.run(shared, f.hash, f.startLine, f.endLine, f.startToken, f.endToken, f.algorithmVersion);
      const analysis = loadDuplicationAnalysis(t.db, { commitSha: COMMIT_A });
      expect(analysis.clusters.length).toBeGreaterThanOrEqual(1);
      const whole = analysis.clusters.find(c => c.instances.some(i => i.path === 'src/one.js') && c.instances.some(i => i.path === 'src/two.js'));
      expect(whole.instances.map(i => i.path)).toEqual(['src/one.js', 'src/two.js']);
      expect(whole.instances[0]).toMatchObject({ startToken: whole.instances[1].startToken, endToken: whole.instances[1].endToken, blobSha: shared });
      expect(whole.sharedTokens).toBeGreaterThan(parsed.duplicationTokens.length / 2);
      expect(analysis.analysis).toMatchObject({ eligibleFiles: 2, status: 'complete' });
      expect(analysis.analysis.eligibleLines).toBeGreaterThan(0);
      expect(loadDuplication(t.db, { commitSha: COMMIT_A })).toEqual(analysis.clusters);
    } finally {
      t.cleanup();
    }
  });
});
