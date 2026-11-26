// DUPACC-004: coherent groups around verified common token regions. Synthetic
// token streams drive the pure grouping worker; persistence runs against a
// fresh Schema.ddl database.
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import * as duplication from '../../../../src/worker/transform/duplication.js';
import { GROUPING_BUDGET } from '../../../../src/worker/transform/groupDuplication.js';
import { DUPLICATION_VERSION, MIN_MATCHED_TOKENS } from '../../../../src/shared/duplication/contract.js';
import { migrateInPlace, DEFAULT_DDL_PATH } from '../../../../src/shared/db/insightDb.js';

/** n tokens; `perLine` tokens share a physical line, `gap` lines separate lines (comments / blank lines). */
const tokens = (n, { gap = 1, perLine = 1, text = i => `op${i}` } = {}) => Array.from({ length: n }, (_, i) => {
  const line = 1 + Math.floor(i / perLine) * gap;
  return { tokenIndex: i, kind: 'syntax', text: text(i), syntaxContext: '[]',
    startOffset: 7 + i * 10, endOffset: 10 + i * 10, startLine: line, endLine: line };
});
const file = (path, ts = tokens(120), blobSha = path) => ({ path, blobSha, language: 'javascript',
  algorithmVersion: DUPLICATION_VERSION, tokens: ts });
const window = (f, startToken, endToken, hash) => ({ ...f, startToken, endToken, hash,
  startLine: f.tokens[startToken].startLine, endLine: f.tokens[endToken - 1].endLine,
  tokens: f.tokens.slice(startToken, endToken) });
/** Discovery windows covering [from, to) of both files in 30-token steps, aligned at equal offsets. */
const pair = (a, b, to = 60, { from = 0, offset = 0, hash = 1 } = {}) => {
  const rows = [];
  for (let s = from, h = hash; s < to; s += 30, h++) {
    const e = Math.min(s + 30, to);
    rows.push(window(a, s, e, h), window(b, s + offset, e + offset, h));
  }
  return rows;
};
const analyze = (rows, options) => duplication.analyzeFingerprints(rows, options);
const paths = result => result.clusters.map(g => g.instances.map(i => i.path));

function permutations(rows) {
  const rotated = [...rows.slice(3), ...rows.slice(0, 3)];
  const interleaved = rows.filter((_, i) => i % 2).concat(rows.filter((_, i) => !(i % 2)));
  return [rows.slice().reverse(), rotated, interleaved];
}

function freshDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(DEFAULT_DDL_PATH, 'utf8'));
  db.exec("INSERT INTO raw_snapshot (commit_sha, committed_at, analysed_at) VALUES ('commit', 0, 0)");
  return db;
}
const blob = (db, sha) => db.prepare(`INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, is_binary, is_generated, parse_status)
  VALUES (?, 'javascript', 1200, 1, 0, 0, 'parsed')`).run(sha);

describe('AC1: every group has a common ordered token region verified against every instance', () => {
  it('verifies the full region against every member and retains direct pair evidence', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(p => file(p));
    const result = analyze([...pair(a, b), ...pair(a, c)]);
    expect(result.clusters).toHaveLength(1);
    const [g] = result.clusters;
    expect(g).toMatchObject({ sharedTokens: 60, instanceCount: 3, duplicatedTokens: 120, algorithmVersion: DUPLICATION_VERSION });
    expect(g.anchor).toEqual(g.instances[0]);
    expect(g.evidence).toHaveLength(2);
    expect(g.supportingPairCount).toBeGreaterThanOrEqual(2);
    for (const [k, e] of g.evidence.entries()) {
      expect(e).toMatchObject({ sharedTokens: 60, matchKind: 'exact', anchor: { path: 'a', startToken: 0, endToken: 60 } });
      expect(e.member).toEqual(g.instances[k + 1]);
    }
    for (const i of g.instances) expect(i.endToken - i.startToken).toBe(g.sharedTokens);
  });
});

describe('AC2: transitive overlap alone never merges groups', () => {
  it('splits the A-B/B-C reproduction when the common core is below the threshold', () => {
    // a ≡ b over b[0,60); b ≡ c over b[30,90): the core b[30,60) has 30 tokens.
    const a = file('a'); const b = file('b');
    const c = file('c', tokens(120, { text: i => `op${i + 30}` }));
    const result = analyze([...pair(a, b), ...pair(b, c, 90, { from: 30, offset: -30, hash: 10 })]);
    expect(paths(result)).toEqual([['a', 'b'], ['b', 'c']]);
    expect(result.clusters.map(g => g.sharedTokens)).toEqual([60, 60]);
    expect(result.clusters[1].instances.map(i => [i.path, i.startToken, i.endToken])).toEqual([['b', 30, 90], ['c', 0, 60]]);
    expect(result.clusters.every(g => g.instanceCount === 2)).toBe(true);
  });

  it('merges all three only around a verified common core meeting the threshold', () => {
    // a ≡ b over 100 tokens; c ≡ b over b[0,60) only.
    const a = file('a'); const b = file('b');
    const c = file('c', tokens(120, { text: i => (i < 60 ? `op${i}` : `other${i}`) }));
    const result = analyze([...pair(a, b, 100), ...pair(b, c, 60, { hash: 1 })]);
    const core = result.clusters.find(g => g.instanceCount === 3);
    expect(core).toBeDefined();
    expect(core.sharedTokens).toBe(60);
    expect(core.sharedTokens).toBeGreaterThanOrEqual(MIN_MATCHED_TOKENS);
    expect(core.instances.map(i => [i.path, i.startToken, i.endToken])).toEqual([['a', 0, 60], ['b', 0, 60], ['c', 0, 60]]);
    expect(core.evidence.map(e => e.member.path)).toEqual(['b', 'c']);
    // The a/b pair's longer region (whose remainder is below the threshold) stays a separate pair group.
    const rest = result.clusters.filter(g => g !== core);
    expect(rest.map(g => [g.sharedTokens, g.instances.map(i => i.path)])).toEqual([[100, ['a', 'b']]]);
    // c is never claimed beyond its verified 60 tokens.
    for (const g of result.clusters) for (const i of g.instances.filter(x => x.path === 'c')) expect(i.endToken).toBeLessThanOrEqual(60);
  });
});

describe('AC3: consistent token alignment and exact spans', () => {
  it('does not merge windows whose token displacement differs', () => {
    const a = file('a'); const b = file('b');
    const bad = analyze([window(a, 0, 30, 1), window(b, 0, 30, 1), window(a, 20, 50, 2), window(b, 30, 60, 2)]);
    expect(bad.clusters).toEqual([]);
  });

  it('persists exact token and offset spans, never the rest of a shared physical line', () => {
    // Four tokens per line: tokens 60..63 share line 16, but only tokens 0..61 match.
    const ts = tokens(120, { perLine: 4 });
    const a = file('a', ts);
    const b = file('b', ts.map((t, i) => (i < 62 ? t : { ...t, text: `different${i}` })));
    const [g] = analyze(pair(a, b, 62)).clusters;
    expect(g.instances[0]).toMatchObject({ startToken: 0, endToken: 62, startOffset: ts[0].startOffset,
      endOffset: ts[61].endOffset, startLine: 1, endLine: 16 });
    expect(g.instances[0].endOffset).toBeLessThan(ts[62].startOffset);
    expect(ts[62].startLine).toBe(16);
  });
});

describe('AC4: shared matched-token size decides eligibility; line spans are display only', () => {
  it('ignores comments and formatting that stretch the physical span', () => {
    const spread = tokens(120, { gap: 100 });
    const small = analyze(pair(file('a'), file('b', spread), MIN_MATCHED_TOKENS - 1));
    expect(small).toMatchObject({ clusters: [], algorithmVersion: DUPLICATION_VERSION });
    const [large] = analyze(pair(file('a'), file('b', spread), MIN_MATCHED_TOKENS)).clusters;
    expect(large.sharedTokens).toBe(MIN_MATCHED_TOKENS);
    expect(large.instances.map(i => i.endLine - i.startLine + 1)).toEqual([50, 4901]);
    expect(large.lineCount).toBe(4901);
  });
});

describe('AC5: same-file copies, shared blobs and determinism', () => {
  const ts = tokens(120, { text: i => `op${i % 60}`, perLine: 1000 }); // every token on line 1
  const a = file('a', ts, 'shared'); const b = file('b', ts, 'shared');
  const rows = [a, b].flatMap(f => [0, 60].flatMap(s => [window(f, s, s + 30, 1), window(f, s + 30, s + 60, 2)]));

  it('keeps same-line same-file copies and the same blob at different paths', () => {
    const result = analyze(rows);
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0].instances.map(i => [i.path, i.blobSha, i.startToken, i.endToken, i.startLine]))
      .toEqual([['a', 'shared', 0, 60, 1], ['a', 'shared', 60, 120, 1], ['b', 'shared', 0, 60, 1], ['b', 'shared', 60, 120, 1]]);
  });

  it('gives identical groups, ids and ranking inputs under input permutation', () => {
    const c = file('c'); const d = file('d'); const e = file('e', tokens(120, { text: i => `op${i + 30}` }));
    const all = [...rows, ...pair(c, d, 90, { hash: 20 }), ...pair(d, e, 90, { from: 30, offset: -30, hash: 40 })];
    const result = analyze(all);
    expect(result.clusters.map(g => g.clusterId)).toEqual(result.clusters.map((_, i) => i + 1));
    for (const shuffled of permutations(all)) expect(analyze(shuffled)).toEqual(result);
    for (const g of result.clusters) expect(g.duplicatedTokens).toBe(g.sharedTokens * (g.instanceCount - 1));
  });
});

describe('AC6: verification failures, budgets and persisted metadata', () => {
  it('rejects hash collisions and inconsistent renaming across individually valid windows', () => {
    const a = file('a', tokens(60).map(t => ({ ...t, kind: 'identifier', text: 'a' })));
    const b = file('b', tokens(60).map((t, i) => ({ ...t, kind: 'identifier', text: i < 30 ? 'x' : 'y' })));
    expect(analyze(pair(a, b))).toMatchObject({ clusters: [], algorithmVersion: DUPLICATION_VERSION,
      analysis: { status: 'complete' } });
    const c = file('c', tokens(60).map(t => ({ ...t, text: 'collision' })));
    expect(analyze(pair(file('a'), c)).clusters).toEqual([]);
  });

  it('reports a grouping budget as incomplete while keeping verified pair groups', () => {
    expect(GROUPING_BUDGET.maxRefinementCuts).toBeGreaterThan(0);
    const a = file('a'); const b = file('b');
    const c = file('c', tokens(120, { text: i => (i < 60 ? `op${i}` : `other${i}`) }));
    const result = analyze([...pair(a, b, 100), ...pair(b, c, 60)], { maxRefinementCuts: 0 });
    expect(result.analysis).toMatchObject({ status: 'incomplete', reason: 'grouping_budget' });
    // Without refinement no common core is claimed: each verified pair region stays its own group.
    expect(paths(result)).toEqual([['a', 'b'], ['a', 'c'], ['b', 'c']]);
  });

  it('persists version and incomplete metadata even with zero verified groups', () => {
    const db = freshDb();
    try {
      const result = analyze(pair(file('a'), file('b')), { maxCandidates: 0 });
      duplication.persistDuplicationAnalysis(db, 'commit', { ...result, analysis: { ...result.analysis, eligibleFiles: 2, eligibleLines: 240 } });
      expect(db.prepare('SELECT * FROM metric_duplication_analysis').get()).toMatchObject({ algorithm_version: DUPLICATION_VERSION,
        status: 'incomplete', reason: 'candidate_budget', candidate_count: 0, verified_count: 0, skipped_count: 2,
        eligible_files: 2, eligible_lines: 240 });
      expect(db.prepare('SELECT count(*) AS n FROM metric_duplication_cluster').get().n).toBe(0);
    } finally { db.close(); }
  });

  it('persists a complete zero-group analysis when every candidate fails verification', () => {
    const db = freshDb();
    try {
      const c = file('c', tokens(60).map(t => ({ ...t, text: 'collision' })));
      duplication.persistDuplicationAnalysis(db, 'commit', analyze(pair(file('a'), c)));
      expect(db.prepare('SELECT * FROM metric_duplication_analysis').get()).toMatchObject({ algorithm_version: DUPLICATION_VERSION,
        status: 'complete', candidate_count: 2, verified_count: 0, skipped_count: 0 });
    } finally { db.close(); }
  });

  it('persists shared size, exact spans and anchor/member evidence atomically and idempotently', () => {
    const db = freshDb();
    try {
      blob(db, 'a');
      const a = file('a', tokens(120, { text: i => `op${i % 60}`, perLine: 1000 }));
      const result = analyze([0, 60].flatMap(s => [window(a, s, s + 30, 1), window(a, s + 30, s + 60, 2)]));
      duplication.persistDuplicationAnalysis(db, 'commit', result);
      expect(db.prepare('SELECT * FROM metric_duplication_cluster').get()).toMatchObject({ cluster_id: 1, shared_tokens: 60,
        instance_count: 2, line_count: 1, algorithm_version: DUPLICATION_VERSION });
      expect(db.prepare('SELECT path, start_line, end_line, start_token, end_token, start_offset, end_offset FROM metric_duplication_instance ORDER BY start_token').all())
        .toEqual([
          { path: 'a', start_line: 1, end_line: 1, start_token: 0, end_token: 60, start_offset: 7, end_offset: 600 },
          { path: 'a', start_line: 1, end_line: 1, start_token: 60, end_token: 120, start_offset: 607, end_offset: 1200 },
        ]);
      expect(db.prepare('SELECT * FROM metric_duplication_evidence').get()).toMatchObject({ anchor_start: 0, member_start: 60, shared_tokens: 60, match_kind: 'exact' });
      duplication.persistDuplicationAnalysis(db, 'commit', result);
      expect(db.prepare('SELECT count(*) AS n FROM metric_duplication_instance').get().n).toBe(2);
    } finally { db.close(); }
  });

  it('migrates schema 41 so same-line copies have distinct token keys and old groups are dropped', () => {
    const db = new Database(':memory:');
    try {
      db.exec(fs.readFileSync(DEFAULT_DDL_PATH, 'utf8'));
      db.exec("INSERT INTO schema_meta VALUES ('schema_version', '41')");
      db.exec(`DROP TABLE metric_duplication_evidence; DROP TABLE metric_duplication_instance; DROP TABLE metric_duplication_cluster;
        CREATE TABLE metric_duplication_cluster (algorithm_version TEXT NOT NULL DEFAULT 'legacy', commit_sha TEXT, cluster_id INTEGER, line_count INTEGER, instance_count INTEGER, PRIMARY KEY (commit_sha, cluster_id));
        CREATE TABLE metric_duplication_instance (commit_sha TEXT, cluster_id INTEGER, path TEXT, start_line INTEGER, end_line INTEGER, start_token INTEGER, end_token INTEGER, PRIMARY KEY (commit_sha, cluster_id, path, start_line));
        INSERT INTO metric_duplication_cluster VALUES ('legacy', 'c', 1, 10, 2);`);
      db.exec(fs.readFileSync(DEFAULT_DDL_PATH, 'utf8').match(/CREATE TABLE metric_duplication_evidence \([\s\S]*?\n\);/)[0]);
      expect(migrateInPlace(db, '41', DEFAULT_DDL_PATH)).toBe(true);
      const cols = db.prepare('PRAGMA table_info(metric_duplication_instance)').all();
      expect(cols.find(c => c.name === 'start_token')?.pk).toBeGreaterThan(0);
      expect(cols.map(c => c.name)).toEqual(expect.arrayContaining(['start_offset', 'end_offset']));
      expect(db.prepare('PRAGMA table_info(metric_duplication_cluster)').all().map(c => c.name)).toContain('shared_tokens');
      expect(db.prepare('SELECT count(*) AS n FROM metric_duplication_cluster').get().n).toBe(0);
    } finally { db.close(); }
  });
});
