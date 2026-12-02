// getComplexity single pass (CXPERF-001, epic 54 FR-263, NFR-084). It runs in the
// perf lane, after the unit files and one file at a time, so parallel test files
// cannot push the timing past its budget (MODST-009). The functional checks are in
// complexityQueries.test.js.
//
// The fixture (about 5,000 files and 20,000 functions) is generated here. The
// pre-CXPERF-001 SQL implementation is kept below as the reference: the new
// getComplexity must return exactly what it returned.
import { describe, it, expect, afterEach } from 'vitest';
import {
  getComplexity,
  resolveThresholds,
  severityOf,
  COMPLEXITY_BUCKETS,
  DEFAULT_FUNCTION_LIMIT,
  DEFAULT_MODULE_LIMIT,
  DEFAULT_TAIL_LIMIT,
} from '../../../../src/main/queries/complexityQueries.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

// --- reference: getComplexity as it was before CXPERF-001 (seven SQL statements) ---

// The SQL is the pre-CXPERF-001 text with one planner hint: MATERIALIZED. It
// changes no result, only the plan; without it the module statement re-runs the
// function join once per file and takes minutes on this fixture.
const REF_FUNCTIONS_CTE = `
  WITH fn AS MATERIALIZED (
    SELECT s.id AS symbol_id, s.kind, s.name, s.qualified_name, s.start_line, s.end_line,
           min(t.path) AS path,
           r.param_count, r.line_count, r.max_nesting,
           m.cyclomatic, m.cognitive, m.band
    FROM metric_function m
    JOIN raw_symbol s ON s.id = m.symbol_id
    JOIN raw_function r ON r.symbol_id = m.symbol_id
    JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha AND t.commit_sha = @commitSha
    GROUP BY s.id
  )`;

function refClampLimit(limit, fallback) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 1000);
}

function refFunctionFromRow(r, thresholds) {
  return {
    symbolId: r.symbol_id,
    name: r.name,
    qualifiedName: r.qualified_name,
    kind: r.kind,
    path: r.path,
    startLine: r.start_line,
    endLine: r.end_line,
    lines: r.line_count,
    cyclomatic: r.cyclomatic,
    cognitive: r.cognitive,
    maxNesting: r.max_nesting,
    params: r.param_count,
    band: r.band,
    severity: severityOf(r.cyclomatic, thresholds),
  };
}

function referenceGetComplexity(db, commitSha, options = {}) {
  const thresholds = resolveThresholds(options);
  const { warn, critical } = thresholds;
  const params = { commitSha, warn, critical };

  const agg = db
    .prepare(
      `${REF_FUNCTIONS_CTE}
       SELECT count(*) AS functions, count(DISTINCT path) AS files,
              coalesce(sum(cyclomatic > @warn), 0) AS overWarn,
              coalesce(sum(cyclomatic > @critical), 0) AS overCritical
       FROM fn`,
    )
    .get(params);
  const n = agg.functions;

  let medianCc = 0;
  let p90Cc = 0;
  if (n > 0) {
    const pct = db.prepare(`${REF_FUNCTIONS_CTE} SELECT cyclomatic FROM fn ORDER BY cyclomatic LIMIT 1 OFFSET @offset`);
    const rank = (p) => Math.max(0, Math.ceil(p * n) - 1);
    medianCc = pct.get({ commitSha, offset: rank(0.5) }).cyclomatic;
    p90Cc = pct.get({ commitSha, offset: rank(0.9) }).cyclomatic;
  }

  const bucketCase = COMPLEXITY_BUCKETS.map(
    (b, i) => `WHEN cyclomatic >= ${b.min}${b.max === null ? '' : ` AND cyclomatic < ${b.max}`} THEN ${i}`,
  ).join(' ');
  const byBucket = new Map(
    db
      .prepare(`${REF_FUNCTIONS_CTE} SELECT CASE ${bucketCase} END AS bucket, count(*) AS functions FROM fn GROUP BY bucket`)
      .all({ commitSha })
      .map((r) => [r.bucket, r.functions]),
  );
  const histogram = COMPLEXITY_BUCKETS.map((b, i) => ({ label: b.label, min: b.min, max: b.max, functions: byBucket.get(i) ?? 0 }));

  const over = db
    .prepare(
      `${REF_FUNCTIONS_CTE}
       SELECT symbol_id, name, qualified_name, path, cyclomatic, cyclomatic - @warn AS excess
       FROM fn WHERE cyclomatic > @warn
       ORDER BY excess DESC, path, start_line`,
    )
    .all({ commitSha, warn });
  const excessTotal = over.reduce((sum, r) => sum + r.excess, 0);
  const tailLimit = refClampLimit(options.tailLimit, DEFAULT_TAIL_LIMIT);
  const top = over.slice(0, tailLimit).map((r) => ({
    symbolId: r.symbol_id,
    name: r.name,
    qualifiedName: r.qualified_name,
    path: r.path,
    cyclomatic: r.cyclomatic,
    excess: r.excess,
    share: excessTotal > 0 ? r.excess / excessTotal : 0,
  }));
  const rest = over.slice(tailLimit);
  const othersExcess = rest.reduce((sum, r) => sum + r.excess, 0);
  const longTail = {
    threshold: warn,
    functionsOver: over.length,
    excessTotal,
    topShare: excessTotal > 0 ? (excessTotal - othersExcess) / excessTotal : 0,
    top,
    others: { functions: rest.length, excess: othersExcess },
  };

  const modules = db
    .prepare(
      `${REF_FUNCTIONS_CTE}
       SELECT f.module_path AS modulePath, count(*) AS functions, avg(fn.cyclomatic) AS avgCc, max(fn.cyclomatic) AS maxCc,
              coalesce(sum(fn.cyclomatic > @warn), 0) AS overWarn, coalesce(sum(fn.cyclomatic > @critical), 0) AS overCritical
       FROM fn JOIN metric_file f ON f.commit_sha = @commitSha AND f.path = fn.path
       GROUP BY f.module_path
       ORDER BY avgCc DESC, functions DESC, f.module_path
       LIMIT @limit`,
    )
    .all({ ...params, limit: refClampLimit(options.moduleLimit, DEFAULT_MODULE_LIMIT) });

  const topFunctions = db
    .prepare(`${REF_FUNCTIONS_CTE} SELECT * FROM fn ORDER BY cyclomatic DESC, cognitive DESC, path, start_line LIMIT @limit`)
    .all({ commitSha, limit: refClampLimit(options.limit, DEFAULT_FUNCTION_LIMIT) })
    .map((r) => refFunctionFromRow(r, thresholds));

  return {
    commitSha,
    thresholds,
    stats: { functions: n, files: agg.files, medianCc, p90Cc, overWarn: agg.overWarn, overCritical: agg.overCritical },
    histogram,
    longTail,
    modules,
    topFunctions,
  };
}

// --- generated fixture ---------------------------------------------------------------

const band = (cc) => (cc <= 5 ? 'low' : cc <= 10 ? 'moderate' : cc <= 20 ? 'high' : 'very_high');
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');

// Paths outside the Basic Multilingual Plane sort differently in UTF-8 and UTF-16.
const WIDE = '\u{1F600}';
const NARROW = '～';

/**
 * Seeds COMMIT_A with about `files` files and `functions` functions, plus a few
 * COMMIT_B functions that must never leak. Built so every ORDER BY key ties:
 * - tie modules with the same average and count (ordered by module path, with
 *   WIDE / NARROW names), and the same average with a smaller count;
 * - functions with equal cyclomatic and cognitive in one file (ordered by start
 *   line) and across files (ordered by path, WIDE / NARROW included);
 * - blobs tracked at two paths (min(t.path), WIDE / NARROW included);
 * - files with functions but no metric_file row.
 * Returns the number of COMMIT_A functions and of those without a metric_file row.
 */
function seedComplexityFixture(db, { files: FILE_COUNT, functions: FN_COUNT }) {
  /** @type {Array<{path: string, sha: string, fns: Array<{cc: number, cog: number, start: number}>, metric: boolean}>} */
  const entries = [];
  const sharedSha = new Map();
  const add = (path, fns, { metric = true, shaKey = null } = {}) => {
    let sha = fakeBlobSha(`${COMMIT_A}:${path}`);
    let owner = true;
    if (shaKey) {
      owner = !sharedSha.has(shaKey);
      if (owner) sharedSha.set(shaKey, sha);
      else sha = sharedSha.get(shaKey);
    }
    entries.push({ path, sha, fns: owner ? fns : [], metric });
  };
  const same = (k, cc, cog) => Array.from({ length: k }, (_, j) => ({ cc, cog, start: 1 + j * 10 }));

  // Module ties: same average and count, ordered by module path.
  for (const m of [`ties/${WIDE}`, `ties/${NARROW}`, 'ties/plain', 'ties/alpha']) add(`${m}/a.js`, same(4, 45, 9));
  // Same average, fewer functions: after the four above.
  add('ties/pair/a.js', same(2, 45, 9));
  // Same average again, through two files of one module.
  add('ties/split/a.js', same(3, 45, 9));
  add('ties/split/b.js', same(3, 45, 9));
  // Blobs at two paths: the function row is at the first path by UTF-8 bytes.
  add('zz/dup.js', same(2, 33, 5), { shaKey: 'dup' });
  add('aa/dup.js', [], { shaKey: 'dup' });
  add(`${WIDE}/dup.js`, same(2, 33, 5), { shaKey: 'dupWide' });
  add(`${NARROW}/dup.js`, [], { shaKey: 'dupWide' });
  // Cross-file path ties with WIDE / NARROW names at the very top of every list.
  for (const p of [`${WIDE}/top.js`, `${NARROW}/top.js`, 'top/top.js']) add(p, same(2, 60, 12));
  // Functions with no metric_file row, at the top of every list and in the bulk.
  add('nometric/top.js', same(2, 60, 12), { metric: false });

  let seeded = entries.reduce((n, e) => n + e.fns.length, 0);
  const bulk = FILE_COUNT - entries.length;
  let state = 12345;
  const rand = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  for (let k = 0; k < bulk; k++) {
    const left = FN_COUNT - seeded;
    const count = Math.max(0, Math.min(Math.round(left / (bulk - k)) + rand(3) - 1, left));
    const fns = [];
    for (let j = 0; j < count; j++) {
      // Mostly small, a long tail up to ~45; repeated values give ties everywhere.
      const r = rand(100);
      const cc = r < 60 ? 1 + rand(5) : r < 85 ? 6 + rand(10) : r < 97 ? 16 + rand(15) : 31 + rand(15);
      // Same cyclomatic and cognitive as the previous function in the file now and then.
      const prev = fns[j - 1];
      fns.push(prev && rand(5) === 0 ? { cc: prev.cc, cog: prev.cog, start: 1 + j * 10 } : { cc, cog: rand(6), start: 1 + j * 10 });
    }
    seeded += fns.length;
    add(`src/m${k % 40}/file${k}.js`, fns, { metric: k % 997 !== 3 });
  }

  seedCommit(db, { commitSha: COMMIT_A, files: entries.map((e) => ({ path: e.path, sha: e.sha, content: 'x\n' })), runStatus: null });
  const noise = ['other.js', 'aa/dup.js'];
  seedCommit(db, { commitSha: COMMIT_B, files: noise.map((path) => ({ path, content: 'y\n' })), runStatus: null });

  const sym = db.prepare(
    `INSERT INTO raw_symbol (blob_sha, kind, name, qualified_name, start_line, end_line) VALUES (?, 'function', ?, ?, ?, ?)`,
  );
  const rfn = db.prepare(
    `INSERT INTO raw_function (symbol_id, blob_sha, param_count, line_count, decision_points, max_nesting, nesting_weight, cognitive)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
  );
  const mfn = db.prepare('INSERT INTO metric_function (symbol_id, cyclomatic, cognitive, band) VALUES (?, ?, ?, ?)');
  const mfile = db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test)
     VALUES (?, ?, ?, 'javascript', 1, ?, ?, ?, 0)`,
  );
  const insertFn = (sha, name, f) => {
    const id = Number(sym.run(sha, name, name, f.start, f.start + 5).lastInsertRowid);
    rfn.run(id, sha, f.cc % 4, 6, f.cc - 1, f.cc % 5, f.cog);
    mfn.run(id, f.cc, f.cog, band(f.cc));
  };
  let noMetricFunctions = 0;
  db.transaction(() => {
    entries.forEach((e, i) => {
      e.fns.forEach((f, j) => insertFn(e.sha, `fn${i}_${j}`, f));
      // A blob at two paths: its functions show at the first path, so every path
      // gets a metric_file row carrying the blob's figures.
      const fns = e.fns.length ? e.fns : entries.find((o) => o.sha === e.sha && o.fns.length)?.fns ?? [];
      if (e.metric) mfile.run(COMMIT_A, e.path, dirOf(e.path), fns.length, fns.reduce((s, f) => s + f.cc, 0), Math.max(0, ...fns.map((f) => f.cc)));
      else noMetricFunctions += e.fns.length;
    });
    for (const path of noise) {
      const s = fakeBlobSha(`${COMMIT_B}:${path}`);
      insertFn(s, `noise_${path}`, { cc: 99, cog: 99, start: 1 });
      mfile.run(COMMIT_B, path, dirOf(path), 1, 99, 99);
    }
  })();
  return { functions: seeded, noMetricFunctions };
}

/** Wraps a database so every prepare() is counted and its SQL recorded. */
function countingDb(db) {
  const sql = [];
  const proxy = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (text) => {
          sql.push(text);
          return target.prepare(text);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { db: proxy, sql };
}

const OPTIONS = [
  {},
  { warn: 15, critical: 30 },
  { warn: 15, critical: 30, limit: 100 },
  { limit: 1000, moduleLimit: 1000, tailLimit: 1000 },
  { warn: 15, critical: 30, limit: 1000, moduleLimit: 1000, tailLimit: 1000 },
  { warn: 15, critical: 30, limit: 7, moduleLimit: 3, tailLimit: 5 },
];
const FULL = 3; // OPTIONS[FULL] returns every module and long-tail row

describe('getComplexity single pass (CXPERF-001, FR-263, NFR-084)', () => {
  const temps = [];
  const fresh = () => {
    const t = makeTempDb();
    temps.push(t);
    return t.db;
  };
  afterEach(() => {
    while (temps.length) temps.pop().cleanup();
  });

  it('returns exactly what the SQL reference returned, for both presets and non-default limits', () => {
    const db = fresh();
    const { functions, noMetricFunctions } = seedComplexityFixture(db, { files: 5000, functions: 20000 });
    expect(functions).toBeGreaterThan(19_000);
    expect(noMetricFunctions).toBeGreaterThan(0);

    const references = OPTIONS.map((options) => {
      const reference = referenceGetComplexity(db, COMMIT_A, options);
      expect(getComplexity(db, COMMIT_A, options), JSON.stringify(options)).toStrictEqual(reference);
      return reference;
    });

    // The fixture really exercises what it claims to.
    const full = references[FULL];
    expect(full.stats.functions).toBe(functions);
    const tiedModules = full.modules.filter((m) => m.avgCc === 45).map((m) => [m.modulePath, m.functions]);
    expect(tiedModules).toEqual([
      ['ties/split', 6],
      ['ties/alpha', 4],
      ['ties/plain', 4],
      [`ties/${NARROW}`, 4],
      [`ties/${WIDE}`, 4],
      ['ties/pair', 2],
    ]);
    // Ties on cyclomatic and cognitive: by path in UTF-8 byte order, then start line.
    // The file with no metric_file row still counts here.
    expect(full.topFunctions.slice(0, 8).map((f) => [f.path, f.startLine])).toEqual([
      ['nometric/top.js', 1],
      ['nometric/top.js', 11],
      ['top/top.js', 1],
      ['top/top.js', 11],
      [`${NARROW}/top.js`, 1],
      [`${NARROW}/top.js`, 11],
      [`${WIDE}/top.js`, 1],
      [`${WIDE}/top.js`, 11],
    ]);
    expect(full.modules.some((m) => m.modulePath === 'nometric')).toBe(false);
    const all = getComplexity(db, COMMIT_A, { limit: 1000 }).topFunctions;
    expect(all.filter((f) => f.path.endsWith('dup.js')).map((f) => f.path)).toEqual(['aa/dup.js', 'aa/dup.js', `${NARROW}/dup.js`, `${NARROW}/dup.js`]);
  }, 120_000);

  it('answers within the NFR-084 300 ms budget on ~5,000 files and 20,000 functions (limit 100)', () => {
    const db = fresh();
    const { functions } = seedComplexityFixture(db, { files: 5000, functions: 20000 });
    let result;
    let best = Infinity;
    // Best of three runs keeps a loaded machine from failing the budget (MODST-009, CQPERF-001).
    for (let run = 0; run < 3; run++) {
      const t0 = performance.now();
      result = getComplexity(db, COMMIT_A, { limit: 100 });
      best = Math.min(best, performance.now() - t0);
    }
    expect(result.stats.functions).toBe(functions);
    expect(result.topFunctions).toHaveLength(100);
    expect(best).toBeLessThan(300);
  }, 60_000);

  it('prepares the same, fixed number of statements however many files the commit has', () => {
    const small = fresh();
    seedComplexityFixture(small, { files: 40, functions: 120 });
    const large = fresh();
    seedComplexityFixture(large, { files: 5000, functions: 20000 });

    const counted = [small, large].map((db) => {
      const c = countingDb(db);
      getComplexity(c.db, COMMIT_A, { limit: 100 });
      getComplexity(c.db, COMMIT_A, { warn: 15, critical: 30, limit: 100 });
      return c.sql;
    });
    expect(counted[0].length).toBe(counted[1].length);
    // One read of the function rows and one read of path -> module_path, per call.
    expect(counted[1]).toHaveLength(4);
    const once = counted[1].slice(0, 2);
    expect(once.filter((s) => /metric_function/.test(s))).toHaveLength(1);
    expect(once.filter((s) => /metric_file/.test(s))).toHaveLength(1);
    // No statement joins the function rows to metric_file.
    for (const s of counted[1]) expect(/metric_function/.test(s) && /metric_file/.test(s)).toBe(false);
  }, 120_000);
});
