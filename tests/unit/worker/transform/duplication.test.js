// Duplication clustering (CQUAL-002, FR-043, NFR-012): matching raw_fingerprint
// windows grouped by hash and merged into maximal duplicated regions, one
// cluster per set of matching regions. The first block runs the pure
// clustering on synthetic fingerprints; the fixture block parses real source
// with the real fingerprint pipeline (exact copy, renamed identifiers, a
// three-way cluster, a non-duplicate); the last block checks the SQL uses
// ix_raw_fingerprint_hash.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MIN_DUPLICATE_LINES,
  MAX_PAIRED_OCCURRENCES,
  SAME_REGION_OVERLAP,
  DUPLICATE_FINGERPRINTS_SQL,
  clusterFingerprints,
  loadDuplication,
} from '../../../../src/worker/transform/duplication.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/duplication');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

/** A window of `lines` lines starting at `start`; the window is `span` lines long. */
const fp = (p, hash, start, span = 5) => ({ path: p, hash, startLine: start, endLine: start + span - 1 });

/** Windows for hashes h1..hn laid out consecutively from `start`, each `span` lines, overlapping by one line. */
function run(p, hashes, start, span = 5) {
  const out = [];
  let s = start;
  for (const h of hashes) {
    out.push(fp(p, h, s, span));
    s += span - 1;
  }
  return out;
}

const shape = (clusters) =>
  clusters.map((c) => ({
    clusterId: c.clusterId,
    lineCount: c.lineCount,
    instanceCount: c.instanceCount,
    instances: c.instances.map((i) => [i.path, i.startLine, i.endLine]),
  }));

describe('clusterFingerprints · synthetic windows', () => {
  it('documents the minimum cluster size and the pairing cap as named constants', () => {
    expect(Number.isInteger(MIN_DUPLICATE_LINES)).toBe(true);
    expect(MIN_DUPLICATE_LINES).toBeGreaterThan(1);
    expect(Number.isInteger(MAX_PAIRED_OCCURRENCES)).toBe(true);
    expect(MAX_PAIRED_OCCURRENCES).toBeGreaterThan(2);
    expect(SAME_REGION_OVERLAP).toBeGreaterThan(0);
    expect(SAME_REGION_OVERLAP).toBeLessThanOrEqual(1);
  });

  it('merges overlapping and adjacent matching windows into one maximal region per file', () => {
    // a: h1 h2 h3 run from line 10; b: the same run from line 40, then an unrelated h9.
    const clusters = clusterFingerprints([
      ...run('a.js', [1, 2, 3], 10),
      ...run('b.js', [1, 2, 3], 40),
      fp('b.js', 9, 80),
      fp('c.js', 7, 1), // a hash seen once never matches
    ]);
    expect(shape(clusters)).toEqual([
      {
        clusterId: 1,
        lineCount: 13,
        instanceCount: 2,
        instances: [
          ['a.js', 10, 22],
          ['b.js', 40, 52],
        ],
      },
    ]);
  });

  it('keeps separate regions apart: adjacent in one file, elsewhere in others', () => {
    // a has X then Y back to back; b has only X; c has only Y. Merging a's
    // windows by adjacency alone would wrongly fuse the two clusters.
    const X = [1, 2, 3];
    const Y = [4, 5, 6];
    const a = [...run('a.js', X, 1), ...run('a.js', Y, 13)];
    const clusters = clusterFingerprints([...a, ...run('b.js', X, 100), ...run('c.js', Y, 200)]);
    expect(shape(clusters)).toEqual([
      { clusterId: 1, lineCount: 13, instanceCount: 2, instances: [['a.js', 1, 13], ['b.js', 100, 112]] },
      { clusterId: 2, lineCount: 13, instanceCount: 2, instances: [['a.js', 13, 25], ['c.js', 200, 212]] },
    ]);
  });

  it('discards clusters below MIN_DUPLICATE_LINES', () => {
    const short = MIN_DUPLICATE_LINES - 1;
    expect(clusterFingerprints([fp('a.js', 1, 1, short), fp('b.js', 1, 1, short)])).toEqual([]);
    const exact = clusterFingerprints([fp('a.js', 1, 1, MIN_DUPLICATE_LINES), fp('b.js', 1, 1, MIN_DUPLICATE_LINES)]);
    expect(exact).toHaveLength(1);
    expect(exact[0].lineCount).toBe(MIN_DUPLICATE_LINES);
  });

  it('discards self-overlapping matches within the same region of one file', () => {
    // Repetitive code: the same hash at overlapping lines of one file.
    const span = MIN_DUPLICATE_LINES + 4;
    expect(clusterFingerprints([fp('a.js', 1, 1, span), fp('a.js', 1, 3, span), fp('a.js', 1, 5, span)])).toEqual([]);
    // Two non-overlapping copies inside one file are a real duplicate.
    const twoCopies = clusterFingerprints([fp('a.js', 1, 1, span), fp('a.js', 1, 50, span)]);
    expect(shape(twoCopies)).toEqual([
      { clusterId: 1, lineCount: span, instanceCount: 2, instances: [['a.js', 1, span], ['a.js', 50, 49 + span]] },
    ]);
  });

  it('builds one cluster with an instance per occurrence for a three-way match', () => {
    const clusters = clusterFingerprints([...run('a.js', [1, 2], 1), ...run('b.js', [1, 2], 1), ...run('c.js', [1, 2], 30)]);
    expect(shape(clusters)).toEqual([
      { clusterId: 1, lineCount: 9, instanceCount: 3, instances: [['a.js', 1, 9], ['b.js', 1, 9], ['c.js', 30, 38]] },
    ]);
  });

  it('merges overlapping regions of the same file inside one cluster (shorter copies elsewhere)', () => {
    // a's region 1-17 matches b fully; c holds only the first half.
    const clusters = clusterFingerprints([...run('a.js', [1, 2, 3, 4], 1), ...run('b.js', [1, 2, 3, 4], 1), ...run('c.js', [1, 2], 1)]);
    expect(clusters).toHaveLength(1);
    expect(shape(clusters)[0].instances).toEqual([
      ['a.js', 1, 17],
      ['b.js', 1, 17],
      ['c.js', 1, 9],
    ]);
    expect(clusters[0].lineCount).toBe(17);
  });

  it('assigns deterministic cluster ids whatever the input order', () => {
    const input = [
      ...run('z.js', [1, 2], 1),
      ...run('m.js', [1, 2], 1),
      ...run('a.js', [5, 6], 1),
      ...run('b.js', [5, 6], 7),
    ];
    const first = shape(clusterFingerprints(input));
    const second = shape(clusterFingerprints([...input].reverse()));
    const third = shape(clusterFingerprints([...input].sort((x, y) => y.hash - x.hash || x.path.localeCompare(y.path))));
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(first.map((c) => c.clusterId)).toEqual([1, 2]);
    expect(first[0].instances[0][0]).toBe('a.js');
    expect(first[1].instances[0][0]).toBe('m.js');
  });

  it('caps pairing for hashes with many occurrences without losing the cluster', () => {
    const n = MAX_PAIRED_OCCURRENCES + 10;
    const input = [];
    for (let i = 0; i < n; i++) input.push(...run(`f${String(i).padStart(4, '0')}.js`, [1, 2], 1));
    const clusters = clusterFingerprints(input);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].instanceCount).toBe(n);
  });
});

describe('clusterFingerprints · parsed fixtures (javascript)', () => {
  let grammars;
  const texts = { base: read('base.js'), exact: read('exact.js'), renamed: read('renamed.js'), unique: read('unique.js') };
  const fns = { base: 'summariseOrders', exact: 'summariseOrders', renamed: 'tallyInvoices' };

  beforeAll(async () => {
    grammars = await loadGrammars({ languages: ['javascript'] });
  });

  /** 1-based first and last line of the duplicated function in a fixture. */
  const fnRange = (name) => {
    // Tolerate CRLF checkouts (core.autocrlf on Windows): '}\r' must still match '}'.
    const lines = texts[name].split(/\r?\n/);
    const start = lines.findIndex((l) => l.startsWith(`export function ${fns[name]}`)) + 1;
    const end = lines.findIndex((l, i) => i >= start && l === '}') + 1;
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return { start, end };
  };

  const fingerprintsOf = (names) =>
    names.flatMap((name) => {
      const r = parseSource({ language: 'javascript', text: texts[name], grammars });
      expect(r.status, r.error ?? '').toBe('parsed');
      expect(r.fingerprints.length, `${name} has fingerprints`).toBeGreaterThan(0);
      return r.fingerprints.map((f) => ({ path: `src/${name}.js`, hash: f.hash, startLine: f.startLine, endLine: f.endLine }));
    });

  /**
   * The instance must sit inside the function and cover most of it. The last
   * matching window may run on to the next declaration's `export` keyword
   * (two lines past the closing brace), never into its differing body.
   */
  const expectInstanceCoversFunction = (inst, name) => {
    const { start, end } = fnRange(name);
    expect(inst.startLine, `${name} start`).toBeGreaterThanOrEqual(start);
    expect(inst.endLine, `${name} end`).toBeLessThanOrEqual(end + 2);
    expect(inst.endLine - inst.startLine + 1, `${name} covers most of the function`).toBeGreaterThanOrEqual((end - start + 1) * 0.6);
  };

  it('an exact duplicate: one cluster with an instance in each file', () => {
    const clusters = clusterFingerprints(fingerprintsOf(['base', 'exact']));
    expect(clusters).toHaveLength(1);
    const [c] = clusters;
    expect(c.clusterId).toBe(1);
    expect(c.instanceCount).toBe(2);
    expect(c.instances.map((i) => i.path)).toEqual(['src/base.js', 'src/exact.js']);
    expectInstanceCoversFunction(c.instances[0], 'base');
    expectInstanceCoversFunction(c.instances[1], 'exact');
    expect(c.lineCount).toBe(Math.max(...c.instances.map((i) => i.endLine - i.startLine + 1)));
    expect(c.lineCount).toBeGreaterThanOrEqual(MIN_DUPLICATE_LINES);
  });

  it('a duplicate with renamed identifiers and changed literals clusters with the original', () => {
    const clusters = clusterFingerprints(fingerprintsOf(['base', 'renamed']));
    expect(clusters).toHaveLength(1);
    const [c] = clusters;
    expect(c.instances.map((i) => i.path)).toEqual(['src/base.js', 'src/renamed.js']);
    expectInstanceCoversFunction(c.instances[0], 'base');
    expectInstanceCoversFunction(c.instances[1], 'renamed');
  });

  it('a three-way cluster: one cluster, three instances', () => {
    const clusters = clusterFingerprints(fingerprintsOf(['base', 'exact', 'renamed', 'unique']));
    expect(clusters).toHaveLength(1);
    const [c] = clusters;
    expect(c.instanceCount).toBe(3);
    expect(c.instances.map((i) => i.path)).toEqual(['src/base.js', 'src/exact.js', 'src/renamed.js']);
    for (const inst of c.instances) expectInstanceCoversFunction(inst, path.basename(inst.path, '.js'));
  });

  it('a non-duplicate: no cluster', () => {
    expect(clusterFingerprints(fingerprintsOf(['base', 'unique']))).toEqual([]);
    expect(clusterFingerprints(fingerprintsOf(['unique']))).toEqual([]);
  });
});

describe('loadDuplication · hash-index lookup', () => {
  it('finds duplicated fingerprints through ix_raw_fingerprint_hash, not by comparing files pairwise', () => {
    const t = makeTempDb();
    try {
      const plan = t.db
        .prepare(`EXPLAIN QUERY PLAN ${DUPLICATE_FINGERPRINTS_SQL}`)
        .all(COMMIT_A)
        .map((r) => r.detail)
        .join('\n');
      expect(plan).toMatch(/SEARCH f USING INDEX ix_raw_fingerprint_hash \(hash=\?\)/);
    } finally {
      t.cleanup();
    }
  });

  it('reads only the commit’s files and expands a blob shared by two paths into two instances', () => {
    const t = makeTempDb();
    try {
      const span = MIN_DUPLICATE_LINES + 2;
      const shared = fakeBlobSha('shared');
      seedCommit(t.db, {
        commitSha: COMMIT_A,
        runStatus: null,
        files: [
          { path: 'src/one.js', content: 'x\n'.repeat(span), sha: shared },
          { path: 'src/two.js', content: 'x\n'.repeat(span), sha: shared },
          { path: 'src/other.js', content: 'y\n'.repeat(span) },
        ],
      });
      const ins = t.db.prepare('INSERT INTO raw_fingerprint (blob_sha, hash, start_line, end_line) VALUES (?, ?, ?, ?)');
      ins.run(shared, 77, 1, span);
      // A blob not in the commit's tree sharing the hash must not take part.
      t.db
        .prepare(
          `INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, is_binary, is_generated, parse_status, parse_error)
           VALUES (?, 'javascript', 1, 1, 0, 0, 'parsed', NULL)`,
        )
        .run(fakeBlobSha('stale'));
      ins.run(fakeBlobSha('stale'), 77, 1, span);
      const clusters = loadDuplication(t.db, { commitSha: COMMIT_A });
      expect(shape(clusters)).toEqual([
        { clusterId: 1, lineCount: span, instanceCount: 2, instances: [['src/one.js', 1, span], ['src/two.js', 1, span]] },
      ]);
    } finally {
      t.cleanup();
    }
  });
});
