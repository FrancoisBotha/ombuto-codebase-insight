// getDuplication load performance (CQPERF-001, epic 24 NFR-047): each distinct
// blob's content is read once per call and sliced by line-start offsets, and
// the output stays identical to the previous implementation. The previous
// algorithm is kept below (referenceGetDuplication) as the reference: it joins
// raw_blob_content into the per-cluster instance query and splits the whole
// file for every instance.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getDuplication,
  codeTokens,
  tokenSimilarity,
  DEFAULT_QUALITY_LIMIT,
  MAX_QUALITY_LIMIT,
} from '../../../../src/main/queries/qualityQueries.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

// --- the previous implementation, kept verbatim as the reference ----------------------

function refSliceLines(text, start, end) {
  return text.split('\n').slice(start - 1, end).join('\n');
}

function refClampLimit(value) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n)) return DEFAULT_QUALITY_LIMIT;
  return Math.min(MAX_QUALITY_LIMIT, Math.max(1, Math.floor(n)));
}

function referenceGetDuplication(db, commitSha, options = {}) {
  const limit = refClampLimit(options.limit);
  const total = db.prepare('SELECT COUNT(*) AS n FROM metric_duplication_cluster WHERE commit_sha = ?').get(commitSha).n;
  const clusterRows = db
    .prepare(
      `SELECT cluster_id, line_count, instance_count FROM metric_duplication_cluster
       WHERE commit_sha = ?
       ORDER BY line_count * instance_count DESC, line_count DESC, cluster_id
       LIMIT ?`,
    )
    .all(commitSha, limit);
  const instancesOf = db.prepare(
    `SELECT i.path, i.start_line, i.end_line, b.language, c.content
     FROM metric_duplication_instance i
     LEFT JOIN raw_tree_entry e ON e.commit_sha = i.commit_sha AND e.path = i.path
     LEFT JOIN raw_blob b ON b.blob_sha = e.blob_sha
     LEFT JOIN raw_blob_content c ON c.blob_sha = e.blob_sha
     WHERE i.commit_sha = ? AND i.cluster_id = ?
     ORDER BY i.path, i.start_line`,
  );
  const clusters = clusterRows.map((cl) => {
    const rows = instancesOf.all(commitSha, cl.cluster_id);
    const tokens = rows.map((r) => (r.content == null ? [] : codeTokens(refSliceLines(r.content, r.start_line, r.end_line), r.language)));
    const instances = rows.map((r, k) => ({
      path: r.path,
      startLine: r.start_line,
      endLine: r.end_line,
      lines: r.end_line - r.start_line + 1,
      tokenCount: tokens[k].length,
      similarity: tokenSimilarity(tokens[0], tokens[k]),
    }));
    const similarity = instances.length ? Math.min(...instances.map((i) => i.similarity)) : 100;
    return {
      clusterId: cl.cluster_id,
      lineCount: cl.line_count,
      instanceCount: cl.instance_count,
      tokenCount: instances.length ? Math.max(...instances.map((i) => i.tokenCount)) : 0,
      similarity,
      kind: similarity === 100 ? 'exact' : 'near',
      instances,
    };
  });
  return { commitSha, available: db.prepare('SELECT 1 FROM metric_file WHERE commit_sha = ? LIMIT 1').get(commitSha) !== undefined, total, clusters };
}

// --- helpers ---------------------------------------------------------------------------

/**
 * Wraps db.prepare so every prepared statement's SQL is recorded and every
 * execution (get / all / iterate) of a statement that reads raw_blob_content
 * is counted. Returns the spy state and a restore function.
 */
function spyOnBlobReads(db) {
  const original = db.prepare;
  const spy = { sql: [], blobReads: 0 };
  db.prepare = function prepare(sql, ...rest) {
    const stmt = original.call(this, sql, ...rest);
    spy.sql.push(sql);
    if (/raw_blob_content/.test(sql)) {
      for (const m of ['get', 'all', 'iterate']) {
        const fn = stmt[m].bind(stmt);
        stmt[m] = (...args) => {
          spy.blobReads++;
          return fn(...args);
        };
      }
    }
    return stmt;
  };
  return { spy, restore: () => (db.prepare = original) };
}

const cluster = (db) => db.prepare('INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, line_count, instance_count) VALUES (?, ?, ?, ?)');
const instance = (db) => db.prepare('INSERT INTO metric_duplication_instance (commit_sha, cluster_id, path, start_line, end_line) VALUES (?, ?, ?, ?, ?)');

const BLOCK = ['function total(items) {', '  let sum = 0;', '  for (const item of items) {', '    sum += item.price;', '  }', '  return sum;', '}'];
const RENAMED = ['function total(rows) {', '  let acc = 0;', '  for (const row of rows) {', '    acc += row.price;', '  }', '  return acc;', '}'];

// A few files shared by many clusters, plus the slicing edge cases:
//   - crlf.js uses CRLF line endings;
//   - nonl.js has no newline after its final line;
//   - short.js is shorter than some instance ranges (ranges past end of file);
//   - nocontent.py has no raw_blob_content row (binary => null content);
//   - missing.js has no raw_tree_entry at all (null language and content).
const SHARED_FILES = [
  { path: 'src/a.js', content: `${[...BLOCK, ...RENAMED, '// trailing comment', ...BLOCK].join('\n')}\n` },
  { path: 'src/b.ts', content: `${[...RENAMED, 'export const x: number = 1;', ...BLOCK].join('\n')}\n` },
  { path: 'src/crlf.js', content: `${[...BLOCK, ...RENAMED].join('\r\n')}\r\n` },
  { path: 'src/nonl.js', content: [...RENAMED, ...BLOCK].join('\n') },
  { path: 'src/short.js', content: 'const a = 1;\nconst b = 2;\n' },
  { path: 'src/empty.js', content: '' },
  { path: 'src/app.py', content: 'def total(items):\n    # sum\n    return sum(i.price for i in items)\n' },
  { path: 'src/nocontent.py', binary: true },
];

function seedShared(db) {
  seedCommit(db, { commitSha: COMMIT_A, files: SHARED_FILES });
  const c = cluster(db);
  const i = instance(db);
  const paths = SHARED_FILES.map((f) => f.path).concat('src/missing.js');
  const ranges = [
    [1, 7],
    [8, 14],
    [3, 9],
    [15, 15],
    [14, 21],
    [1, 1],
    [2, 3],
    [10, 40], // past end of most files
    [100, 120], // entirely past end of file
  ];
  let id = 0;
  db.transaction(() => {
    for (let k = 0; k < 60; k++) {
      id++;
      const n = 2 + (k % 5);
      const [s, e] = ranges[k % ranges.length];
      c.run(COMMIT_A, id, e - s + 1, n);
      for (let j = 0; j < n; j++) {
        const p = paths[(k + j * 3) % paths.length];
        const [s2, e2] = ranges[(k + j) % ranges.length];
        i.run(COMMIT_A, id, p, j === 0 ? s : s2, j === 0 ? e : e2);
      }
    }
    // A cluster without instances.
    c.run(COMMIT_A, ++id, 4, 0);
  })();
  return paths;
}

describe('getDuplication (CQPERF-001 load performance)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  it('gives output identical to the previous implementation when many instances share the same few files', () => {
    seedShared(db);
    const expected = referenceGetDuplication(db, COMMIT_A);
    expect(expected.clusters.length).toBeGreaterThan(50);
    expect(expected.clusters.some((c) => c.kind === 'near')).toBe(true);
    expect(getDuplication(db, COMMIT_A)).toEqual(expected);
    // Same order and same limit handling.
    expect(getDuplication(db, COMMIT_A, { limit: 7 })).toEqual(referenceGetDuplication(db, COMMIT_A, { limit: 7 }));
  });

  it('slices CRLF files, files without a final newline and ranges past end of file the same as before', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: SHARED_FILES });
    const c = cluster(db);
    const i = instance(db);
    const cases = [
      ['src/crlf.js', 1, 7],
      ['src/crlf.js', 8, 14],
      ['src/crlf.js', 14, 15], // last line plus the empty line after the final CRLF
      ['src/nonl.js', 8, 14], // ends on the final line without newline
      ['src/nonl.js', 14, 30],
      ['src/short.js', 2, 9],
      ['src/short.js', 3, 3], // the empty "line" after the final newline
      ['src/short.js', 50, 60],
      ['src/empty.js', 1, 3],
    ];
    cases.forEach(([p, s, e], k) => {
      c.run(COMMIT_A, k + 1, e - s + 1, 2);
      i.run(COMMIT_A, k + 1, 'src/a.js', 1, 7);
      i.run(COMMIT_A, k + 1, p, s, e);
    });
    const expected = referenceGetDuplication(db, COMMIT_A);
    expect(getDuplication(db, COMMIT_A)).toEqual(expected);
    const crlf = expected.clusters.find((cl) => cl.clusterId === 1);
    expect(crlf.instances[1].tokenCount).toBe(codeTokens(BLOCK.join('\n'), 'javascript').length);
  });

  it('gives empty tokens for an instance whose content is null', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: SHARED_FILES });
    cluster(db).run(COMMIT_A, 1, 3, 3);
    const i = instance(db);
    i.run(COMMIT_A, 1, 'src/nocontent.py', 1, 3);
    i.run(COMMIT_A, 1, 'src/missing.js', 1, 3);
    i.run(COMMIT_A, 1, 'src/a.js', 1, 3);
    const d = getDuplication(db, COMMIT_A);
    expect(d).toEqual(referenceGetDuplication(db, COMMIT_A));
    const byPath = Object.fromEntries(d.clusters[0].instances.map((x) => [x.path, x]));
    expect(byPath['src/nocontent.py'].tokenCount).toBe(0);
    expect(byPath['src/missing.js'].tokenCount).toBe(0);
    expect(byPath['src/a.js'].tokenCount).toBeGreaterThan(0);
  });

  it('reads each distinct blob from raw_blob_content once per call, and again on the next call', () => {
    seedShared(db);
    const distinctBlobs = db
      .prepare(
        `SELECT COUNT(DISTINCT e.blob_sha) AS n
         FROM metric_duplication_instance i
         JOIN raw_tree_entry e ON e.commit_sha = i.commit_sha AND e.path = i.path
         WHERE i.commit_sha = ?`,
      )
      .get(COMMIT_A).n;
    const clusters = db.prepare('SELECT COUNT(*) AS n FROM metric_duplication_cluster WHERE commit_sha = ?').get(COMMIT_A).n;
    expect(distinctBlobs).toBe(SHARED_FILES.length);
    expect(clusters).toBeGreaterThan(distinctBlobs);

    const { spy, restore } = spyOnBlobReads(db);
    try {
      getDuplication(db, COMMIT_A);
      expect(spy.blobReads).toBe(distinctBlobs);
      // The per-cluster instance query no longer joins raw_blob_content.
      const instanceSql = spy.sql.filter((s) => /metric_duplication_instance/.test(s));
      expect(instanceSql.length).toBeGreaterThan(0);
      for (const s of instanceSql) expect(s).not.toMatch(/raw_blob_content/);

      // No cache kept across calls: a second call reads every blob again.
      spy.blobReads = 0;
      getDuplication(db, COMMIT_A);
      expect(spy.blobReads).toBe(distinctBlobs);
    } finally {
      restore();
    }
  });

  it('sees content changes between calls (no module-level cache)', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: SHARED_FILES });
    cluster(db).run(COMMIT_A, 1, 7, 2);
    const i = instance(db);
    i.run(COMMIT_A, 1, 'src/a.js', 1, 7);
    i.run(COMMIT_A, 1, 'src/b.ts', 8, 14);
    const before = getDuplication(db, COMMIT_A);
    db.prepare('UPDATE raw_blob_content SET content = ? WHERE blob_sha = ?').run('x\n', fakeBlobSha(`${COMMIT_A}:src/a.js`));
    const after = getDuplication(db, COMMIT_A);
    expect(after).toEqual(referenceGetDuplication(db, COMMIT_A));
    expect(after).not.toEqual(before);
  });

  it('answers within the NFR-047 400 ms budget on ~3,000 files and 1,500 clusters (default limit 500)', () => {
    const FILE_COUNT = 3000;
    const CLUSTERS = 1500;
    const body = (k) =>
      Array.from({ length: 300 }, (_, n) => (n % 10 === 0 ? `// section ${n}` : `  const v${k}_${n} = items[${n}].price * ${n % 7} + offset; // ${n}`));
    const files = Array.from({ length: FILE_COUNT }, (_, k) => ({ path: `src/m${k % 30}/file${k}.js`, content: `${body(k).join('\n')}\n` }));
    seedCommit(db, { commitSha: COMMIT_A, files });
    const c = cluster(db);
    const i = instance(db);
    db.transaction(() => {
      for (let k = 0; k < CLUSTERS; k++) {
        const n = 2 + (k % 4);
        const len = 6 + (k % 30);
        c.run(COMMIT_A, k + 1, len, n);
        for (let j = 0; j < n; j++) {
          // Hot files: most instances fall in a few hundred files, as on a real repo.
          const f = (k * 7 + j * 131) % (j === 0 ? 300 : FILE_COUNT);
          const s = 1 + ((k * 13 + j * 29) % 260);
          i.run(COMMIT_A, k + 1, files[f].path, s, s + len - 1);
        }
      }
    })();

    const { spy, restore } = spyOnBlobReads(db);
    let result;
    let best = Infinity;
    try {
      // Best of three runs keeps a loaded machine from failing the budget (MODST-009).
      for (let run = 0; run < 3; run++) {
        spy.blobReads = 0;
        const t0 = performance.now();
        result = getDuplication(db, COMMIT_A);
        best = Math.min(best, performance.now() - t0);
        const distinct = new Set(result.clusters.flatMap((cl) => cl.instances.map((x) => x.path))).size;
        expect(spy.blobReads).toBe(distinct);
      }
    } finally {
      restore();
    }
    expect(result.total).toBe(CLUSTERS);
    expect(result.clusters).toHaveLength(DEFAULT_QUALITY_LIMIT);
    expect(best).toBeLessThan(400);
  }, 60_000);
});
