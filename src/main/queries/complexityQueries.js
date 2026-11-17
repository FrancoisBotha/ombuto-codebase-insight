// Read-only queries for the Complexity screen (FR-013, FR-014) and the Files
// Metrics tab (FR-016), over metric_function and metric_file joined back to
// raw_symbol, raw_function and raw_tree_entry for one commit. Nothing writes.
//
// Scoping: metric_function is keyed by symbol, and a symbol belongs to a blob,
// so "the functions of a commit" are the metric_function rows whose blob is in
// that commit's raw_tree_entry. A blob tracked at two paths yields one function
// row (at the first path), not two. Before the Transform stage has run, every
// query returns zero counts and empty lists, never an error.
//
// Thresholds: the screen's warn/critical pair (10/20 or 15/30) is passed in and
// drives the "over" counts, the long tail and each row's severity. The stored
// metric_function.band is fixed (src/worker/transform/complexityBands.js) and is
// returned alongside so the UI can show either.

/** Histogram buckets on cyclomatic complexity; `max` is exclusive, null = open-ended. */
export const COMPLEXITY_BUCKETS = Object.freeze([
  { label: '1–2', min: 1, max: 3 },
  { label: '3–5', min: 3, max: 6 },
  { label: '6–10', min: 6, max: 11 },
  { label: '11–15', min: 11, max: 16 },
  { label: '16–20', min: 16, max: 21 },
  { label: '21–30', min: 21, max: 31 },
  { label: '31+', min: 31, max: null },
]);

export const DEFAULT_THRESHOLDS = Object.freeze({ warn: 10, critical: 20 });
export const DEFAULT_FUNCTION_LIMIT = 50;
export const DEFAULT_MODULE_LIMIT = 25;
export const DEFAULT_TAIL_LIMIT = 12;

// One row per function of the commit, with everything the screen shows.
const FUNCTIONS_CTE = `
  WITH fn AS (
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

/**
 * Validated warn/critical pair: positive integers with warn < critical, else
 * the defaults. Invalid input from the renderer degrades, it doesn't throw.
 */
export function resolveThresholds(options = {}) {
  const warn = Number(options.warn);
  const critical = Number(options.critical);
  if (Number.isInteger(warn) && Number.isInteger(critical) && warn >= 1 && warn < critical) return { warn, critical };
  return { ...DEFAULT_THRESHOLDS };
}

/** Severity for a cyclomatic value under a threshold pair, as the screen colours it. */
export function severityOf(cyclomatic, { warn, critical }) {
  return cyclomatic > critical ? 'critical' : cyclomatic > warn ? 'warning' : 'info';
}

function clampLimit(limit, fallback) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 1000);
}

function functionFromRow(r, thresholds) {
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

/**
 * Everything the Complexity screen needs for one commit, in one call.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{warn?: number, critical?: number, limit?: number, moduleLimit?: number, tailLimit?: number}} [options]
 * @returns {{commitSha: string, thresholds: {warn: number, critical: number},
 *            stats: {functions: number, files: number, medianCc: number, p90Cc: number, overWarn: number, overCritical: number},
 *            histogram: Array<{label: string, min: number, max: number|null, functions: number}>,
 *            longTail: {threshold: number, functionsOver: number, excessTotal: number, topShare: number,
 *                       top: Array<{symbolId: number, name: string, qualifiedName: string|null, path: string, cyclomatic: number, excess: number, share: number}>,
 *                       others: {functions: number, excess: number}},
 *            modules: Array<{modulePath: string, functions: number, avgCc: number, maxCc: number, overWarn: number, overCritical: number}>,
 *            topFunctions: Array<object>}}
 */
export function getComplexity(db, commitSha, options = {}) {
  const thresholds = resolveThresholds(options);
  const { warn, critical } = thresholds;
  const params = { commitSha, warn, critical };

  // --- stat strip -------------------------------------------------------------
  const agg = db
    .prepare(
      `${FUNCTIONS_CTE}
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
    // Nearest-rank percentile: the ceil(p * n)-th smallest cyclomatic value.
    const pct = db.prepare(`${FUNCTIONS_CTE} SELECT cyclomatic FROM fn ORDER BY cyclomatic LIMIT 1 OFFSET @offset`);
    const rank = (p) => Math.max(0, Math.ceil(p * n) - 1);
    medianCc = pct.get({ commitSha, offset: rank(0.5) }).cyclomatic;
    p90Cc = pct.get({ commitSha, offset: rank(0.9) }).cyclomatic;
  }

  // --- distribution ---------------------------------------------------------------
  const bucketCase = COMPLEXITY_BUCKETS.map(
    (b, i) => `WHEN cyclomatic >= ${b.min}${b.max === null ? '' : ` AND cyclomatic < ${b.max}`} THEN ${i}`,
  ).join(' ');
  const byBucket = new Map(
    db
      .prepare(`${FUNCTIONS_CTE} SELECT CASE ${bucketCase} END AS bucket, count(*) AS functions FROM fn GROUP BY bucket`)
      .all({ commitSha })
      .map((r) => [r.bucket, r.functions]),
  );
  const histogram = COMPLEXITY_BUCKETS.map((b, i) => ({ label: b.label, min: b.min, max: b.max, functions: byBucket.get(i) ?? 0 }));

  // --- long tail: who holds the complexity above the warn threshold ------------------
  const over = db
    .prepare(
      `${FUNCTIONS_CTE}
       SELECT symbol_id, name, qualified_name, path, cyclomatic, cyclomatic - @warn AS excess
       FROM fn WHERE cyclomatic > @warn
       ORDER BY excess DESC, path, start_line`,
    )
    .all({ commitSha, warn });
  const excessTotal = over.reduce((sum, r) => sum + r.excess, 0);
  const tailLimit = clampLimit(options.tailLimit, DEFAULT_TAIL_LIMIT);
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

  // --- average CC by module ------------------------------------------------------------
  const modules = db
    .prepare(
      `${FUNCTIONS_CTE}
       SELECT f.module_path AS modulePath, count(*) AS functions, avg(fn.cyclomatic) AS avgCc, max(fn.cyclomatic) AS maxCc,
              coalesce(sum(fn.cyclomatic > @warn), 0) AS overWarn, coalesce(sum(fn.cyclomatic > @critical), 0) AS overCritical
       FROM fn JOIN metric_file f ON f.commit_sha = @commitSha AND f.path = fn.path
       GROUP BY f.module_path
       ORDER BY avgCc DESC, functions DESC, f.module_path
       LIMIT @limit`,
    )
    .all({ ...params, limit: clampLimit(options.moduleLimit, DEFAULT_MODULE_LIMIT) });

  // --- most complex functions ----------------------------------------------------------
  const topFunctions = db
    .prepare(`${FUNCTIONS_CTE} SELECT * FROM fn ORDER BY cyclomatic DESC, cognitive DESC, path, start_line LIMIT @limit`)
    .all({ commitSha, limit: clampLimit(options.limit, DEFAULT_FUNCTION_LIMIT) })
    .map((r) => functionFromRow(r, thresholds));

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

/**
 * One file's metrics for the Files Metrics tab and heat gutter: the tiles
 * from metric_file (null until the Transform stage has run, and for binary
 * files) and its functions in line order (empty until then). Null when the
 * path is not tracked at the commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath  repo-relative path
 * @param {{warn?: number, critical?: number}} [options]
 * @returns {{commitSha: string, path: string,
 *            file: {language: string|null, modulePath: string, lines: number, loc: number, functionCount: number,
 *                   complexitySum: number, complexityMax: number, complexityAvg: number, isTest: boolean} | null,
 *            functions: Array<object>} | null}
 */
export function getFileMetrics(db, commitSha, filePath, options = {}) {
  if (typeof filePath !== 'string') throw new TypeError('complexityQueries: path must be a string');
  const thresholds = resolveThresholds(options);

  const tracked = db
    .prepare(
      `SELECT t.blob_sha, b.line_count
       FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha
       WHERE t.commit_sha = ? AND t.path = ?`,
    )
    .get(commitSha, filePath);
  if (!tracked) return null;

  const f = db
    .prepare(
      `SELECT language, module_path, loc, function_count, complexity_sum, complexity_max, is_test
       FROM metric_file WHERE commit_sha = ? AND path = ?`,
    )
    .get(commitSha, filePath);
  const file = f
    ? {
        language: f.language,
        modulePath: f.module_path,
        lines: tracked.line_count,
        loc: f.loc,
        functionCount: f.function_count,
        complexitySum: f.complexity_sum,
        complexityMax: f.complexity_max,
        complexityAvg: f.function_count > 0 ? f.complexity_sum / f.function_count : 0,
        isTest: f.is_test === 1,
      }
    : null;

  const functions = db
    .prepare(
      `SELECT s.id AS symbol_id, s.kind, s.name, s.qualified_name, s.start_line, s.end_line,
              r.param_count, r.line_count, r.max_nesting, m.cyclomatic, m.cognitive, m.band
       FROM metric_function m
       JOIN raw_symbol s ON s.id = m.symbol_id
       JOIN raw_function r ON r.symbol_id = m.symbol_id
       WHERE s.blob_sha = ?
       ORDER BY s.start_line, s.end_line DESC, s.id`,
    )
    .all(tracked.blob_sha)
    .map((r) => {
      const { path: _omit, ...fn } = functionFromRow({ ...r, path: filePath }, thresholds);
      return fn;
    });

  return { commitSha, path: filePath, file, functions };
}
