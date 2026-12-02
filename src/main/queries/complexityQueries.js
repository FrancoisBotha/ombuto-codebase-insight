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

// One row per function of the commit, with everything the screen shows. A blob
// at two paths gives one row at min(t.path), the first path in UTF-8 byte order.
const FUNCTIONS_SQL = `
  SELECT s.id AS symbol_id, s.kind, s.name, s.qualified_name, s.start_line, s.end_line,
         min(t.path) AS path,
         r.param_count, r.line_count, r.max_nesting,
         m.cyclomatic, m.cognitive, m.band
  FROM metric_function m
  JOIN raw_symbol s ON s.id = m.symbol_id
  JOIN raw_function r ON r.symbol_id = m.symbol_id
  JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha AND t.commit_sha = ?
  GROUP BY s.id`;

// The commit's path -> module_path map, read on its own. Joining it to the
// function rows in SQL re-ran the whole function join once per file (CXPERF-001).
const MODULE_PATHS_SQL = 'SELECT path, module_path FROM metric_file WHERE commit_sha = ?';

/**
 * Text order as SQLite's BINARY collation sees it: UTF-8 bytes, which is
 * code-point order. Plain `<` compares UTF-16 code units, which differs for
 * characters outside the Basic Multilingual Plane.
 */
function compareText(a, b) {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let x = a.charCodeAt(i);
    let y = b.charCodeAt(i);
    if (x === y) continue;
    // Surrogates (D800–DFFF) encode code points above FFFF: lift them above E000–FFFF.
    if (x >= 0xd800 && y >= 0xd800) {
      x = x >= 0xe000 ? x - 0x800 : x + 0x2000;
      y = y >= 0xe000 ? y - 0x800 : y + 0x2000;
    }
    return x - y;
  }
  return a.length - b.length;
}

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

  // Two reads; everything else is derived below. Both live only for this call.
  const rows = db.prepare(FUNCTIONS_SQL).all(commitSha);
  const moduleOf = new Map(db.prepare(MODULE_PATHS_SQL).raw().all(commitSha));

  // --- stat strip -------------------------------------------------------------
  const n = rows.length;
  const files = new Set();
  let overWarn = 0;
  let overCritical = 0;
  const ccs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    files.add(r.path);
    if (r.cyclomatic > warn) overWarn++;
    if (r.cyclomatic > critical) overCritical++;
    ccs[i] = r.cyclomatic;
  }

  let medianCc = 0;
  let p90Cc = 0;
  if (n > 0) {
    // Nearest-rank percentile: the ceil(p * n)-th smallest cyclomatic value.
    ccs.sort();
    const rank = (p) => Math.max(0, Math.ceil(p * n) - 1);
    medianCc = ccs[rank(0.5)];
    p90Cc = ccs[rank(0.9)];
  }

  // --- distribution ---------------------------------------------------------------
  const counts = COMPLEXITY_BUCKETS.map(() => 0);
  for (const r of rows) {
    const i = COMPLEXITY_BUCKETS.findIndex((b) => r.cyclomatic >= b.min && (b.max === null || r.cyclomatic < b.max));
    if (i >= 0) counts[i]++;
  }
  const histogram = COMPLEXITY_BUCKETS.map((b, i) => ({ label: b.label, min: b.min, max: b.max, functions: counts[i] }));

  // --- long tail: who holds the complexity above the warn threshold ------------------
  // ORDER BY excess DESC, path, start_line.
  const over = rows
    .filter((r) => r.cyclomatic > warn)
    .sort((a, b) => b.cyclomatic - a.cyclomatic || compareText(a.path, b.path) || a.start_line - b.start_line || a.symbol_id - b.symbol_id);
  let excessTotal = 0;
  for (const r of over) excessTotal += r.cyclomatic - warn;
  const tailLimit = clampLimit(options.tailLimit, DEFAULT_TAIL_LIMIT);
  const top = over.slice(0, tailLimit).map((r) => ({
    symbolId: r.symbol_id,
    name: r.name,
    qualifiedName: r.qualified_name,
    path: r.path,
    cyclomatic: r.cyclomatic,
    excess: r.cyclomatic - warn,
    share: excessTotal > 0 ? (r.cyclomatic - warn) / excessTotal : 0,
  }));
  const rest = over.slice(tailLimit);
  const othersExcess = rest.reduce((sum, r) => sum + (r.cyclomatic - warn), 0);
  const longTail = {
    threshold: warn,
    functionsOver: over.length,
    excessTotal,
    topShare: excessTotal > 0 ? (excessTotal - othersExcess) / excessTotal : 0,
    top,
    others: { functions: rest.length, excess: othersExcess },
  };

  // --- average CC by module ------------------------------------------------------------
  // Functions whose file has no metric_file row have no module: they are left
  // out here only. ORDER BY avgCc DESC, functions DESC, module_path.
  const byModule = new Map();
  for (const r of rows) {
    const modulePath = moduleOf.get(r.path);
    if (modulePath === undefined) continue;
    let m = byModule.get(modulePath);
    if (!m) {
      m = { modulePath, functions: 0, sum: 0, maxCc: r.cyclomatic, overWarn: 0, overCritical: 0 };
      byModule.set(modulePath, m);
    }
    m.functions++;
    m.sum += r.cyclomatic;
    if (r.cyclomatic > m.maxCc) m.maxCc = r.cyclomatic;
    if (r.cyclomatic > warn) m.overWarn++;
    if (r.cyclomatic > critical) m.overCritical++;
  }
  const modules = [...byModule.values()]
    .map((m) => ({
      modulePath: m.modulePath,
      functions: m.functions,
      avgCc: m.sum / m.functions,
      maxCc: m.maxCc,
      overWarn: m.overWarn,
      overCritical: m.overCritical,
    }))
    .sort((a, b) => b.avgCc - a.avgCc || b.functions - a.functions || compareText(a.modulePath, b.modulePath))
    .slice(0, clampLimit(options.moduleLimit, DEFAULT_MODULE_LIMIT));

  // --- most complex functions ----------------------------------------------------------
  // ORDER BY cyclomatic DESC, cognitive DESC, path, start_line.
  const topFunctions = rows
    .sort(
      (a, b) =>
        b.cyclomatic - a.cyclomatic ||
        b.cognitive - a.cognitive ||
        compareText(a.path, b.path) ||
        a.start_line - b.start_line ||
        a.symbol_id - b.symbol_id,
    )
    .slice(0, clampLimit(options.limit, DEFAULT_FUNCTION_LIMIT))
    .map((r) => functionFromRow(r, thresholds));

  return {
    commitSha,
    thresholds,
    stats: { functions: n, files: files.size, medianCc, p90Cc, overWarn, overCritical },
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
