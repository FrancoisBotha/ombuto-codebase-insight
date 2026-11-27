// Read-only Code Quality queries for epic 7 (CQUAL-007, FR-047): the stat
// strip behind the tab count pills, and the Duplication, Dead Code, Type
// Safety (smells), TODOs and Tests tabs. Over metric_file,
// metric_duplication_cluster / _instance, metric_dead_code, metric_smell and
// raw_todo / raw_symbol / raw_blame_range for one analysed commit. Nothing
// writes.
//
// Every finding carries `path`, `startLine` and `endLine` (1-based,
// inclusive) so the UI can open Files at those lines. Single-line findings
// (smells, TODOs) have startLine = endLine; whole-file findings (unimported
// files, untested files) span the whole file (1 .. line count, at least 1).
//
// Generated and vendored files never appear: Transform leaves them out of the
// metric_* quality tables and gives them NULL todo_count / has_test, and TODOs are filtered on raw_blob.is_generated (TODO_AGE_CTE).
//
// Duplication (DUPACC-005) lives in duplicationQueries.js: verified groups
// with their stored match kind, shared token size, spans, algorithm version
// and completeness, the duplicated-line coverage and bounded pair evidence.
// No token-overlap (Dice) score is computed anywhere; getDuplication is
// re-exported from there.
//
// Without metrics (Transform not run) every query answers empty lists and
// zero counts with `available: false`, never an error.
import { TODO_AGE_CTE, todoAgeDays } from './todoAge.js';
import { DEFAULT_QUALITY_LIMIT, MAX_QUALITY_LIMIT, clampLimit } from './qualityLimits.js';
import { getDuplication, getDuplicationCoverage } from './duplicationQueries.js';
import { rustTestRegions } from '../../worker/transform/rustTestRegions.js';

export { DEFAULT_QUALITY_LIMIT, MAX_QUALITY_LIMIT, getDuplication };

function hasMetrics(db, commitSha) {
  return db.prepare('SELECT 1 FROM metric_file WHERE commit_sha = ? LIMIT 1').get(commitSha) !== undefined;
}

const byCountThenKey = (key) => (a, b) => b.count - a.count || (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

// --- stat strip --------------------------------------------------------------------------

/**
 * The commit's dead-code counts (DEADC-012, epic 39 FR 11). Only confident
 * findings are counted and scored: possible_dynamic_use = 0 and a reason other
 * than test_only_use. The uncertain ones are counted apart and still listed by
 * getDeadCode. A finding that is both test-only and possibly dynamic is in
 * both uncertain counts, so total can be less than their sum plus count.
 *   count               confident findings
 *   unreferencedExports / unimportedFiles / unusedPrivates  confident, by reason
 *   possibleDynamicUse  findings flagged possible dynamic use (any reason)
 *   testOnlyUse         test_only_use findings (either flag)
 *   total               every finding
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{count: number, unreferencedExports: number, unimportedFiles: number, unusedPrivates: number,
 *            possibleDynamicUse: number, testOnlyUse: number, total: number}}
 */
export function getDeadCodeCounts(db, commitSha) {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(confident), 0) AS count,
              COALESCE(SUM(confident AND reason = 'unreferenced_export'), 0) AS unreferenced_exports,
              COALESCE(SUM(confident AND reason = 'unimported_file'), 0) AS unimported_files,
              COALESCE(SUM(confident AND reason = 'unused_private'), 0) AS unused_privates,
              COALESCE(SUM(possible_dynamic_use <> 0), 0) AS dynamic,
              COALESCE(SUM(reason = 'test_only_use'), 0) AS test_only,
              COUNT(*) AS total
       FROM (SELECT reason, possible_dynamic_use,
                    (possible_dynamic_use = 0 AND reason <> 'test_only_use') AS confident
             FROM metric_dead_code WHERE commit_sha = ?)`,
    )
    .get(commitSha);
  return {
    count: r.count,
    unreferencedExports: r.unreferenced_exports,
    unimportedFiles: r.unimported_files,
    unusedPrivates: r.unused_privates,
    possibleDynamicUse: r.dynamic,
    testOnlyUse: r.test_only,
    total: r.total,
  };
}

/**
 * The Code Quality stat strip and the tab count pills (`counts`):
 *   - duplication: getDuplicationCoverage (duplicationQueries.js): groups and
 *     instances of the current verified analysis, duplicated lines (verified
 *     spans once per path) of the eligible files' lines and their share, with
 *     availability, completeness and the percentage definition; pill = groups;
 *   - deadCode: confident findings (count) by reason, the uncertain ones
 *     (possible dynamic use, test only use) and all findings (total); pill =
 *     confident findings (getDeadCodeCounts, DEADC-012);
 *   - smells: findings by severity; pill = findings;
 *   - docsTodos: TODO / FIXME / HACK / XXX rows; pill = those rows;
 *   - tests: source files without tests, of all source files, test files,
 *     the test : source ratio and the files tested by inline tests
 *     (getInlineTestedFiles, TSAFE-006); pill = untested files.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function getQualityStats(db, commitSha) {
  const available = hasMetrics(db, commitSha);

  const duplication = getDuplicationCoverage(db, commitSha);

  const dead = getDeadCodeCounts(db, commitSha);

  const smells = db
    .prepare(
      `SELECT COUNT(*) AS count,
              COALESCE(SUM(severity = 'info'), 0) AS info,
              COALESCE(SUM(severity = 'warning'), 0) AS warning,
              COALESCE(SUM(severity = 'error'), 0) AS error
       FROM metric_smell WHERE commit_sha = ?`,
    )
    .get(commitSha);

  const todos = db.prepare(`${TODO_AGE_CTE} SELECT COUNT(*) AS n FROM todo_age`).get({ commitSha }).n;
  const files = db
    .prepare(
      `SELECT COALESCE(SUM(has_test = 0), 0) AS untested,
              COALESCE(SUM(has_test = 1), 0) AS tested,
              COALESCE(SUM(has_test IS NOT NULL), 0) AS sources,
              COALESCE(SUM(is_test = 1), 0) AS tests
       FROM metric_file WHERE commit_sha = ?`,
    )
    .get(commitSha);

  const deadCode = dead;
  const smellStats = { count: smells.count, bySeverity: { info: smells.info, warning: smells.warning, error: smells.error } };
  const docsTodos = { count: todos, todos };
  const tests = {
    count: files.untested,
    untestedFiles: files.untested,
    testedFiles: files.tested,
    sourceFiles: files.sources,
    testFiles: files.tests,
    testToSourceRatio: files.sources > 0 ? files.tests / files.sources : null,
    inlineTestedFiles: getInlineTestedFiles(db, commitSha).length,
  };
  return {
    commitSha,
    available,
    duplication,
    deadCode,
    smells: smellStats,
    docsTodos,
    tests,
    counts: {
      duplication: duplication.clusters,
      deadCode: deadCode.count,
      smells: smellStats.count,
      docsTodos: docsTodos.count,
      tests: tests.count,
    },
  };
}

// --- dead code ---------------------------------------------------------------------------

/**
 * Likely dead code, ordered by path then line: reason, the symbol (name,
 * kind, lines) for symbol findings, the whole file for unimported files, and
 * the possible-dynamic-use flag. `likely` is always true: static analysis
 * cannot see reflection, dynamic imports or framework entry points.
 * `lastCommitAt` is the file's last change (null without history).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{limit?: number}} [options]
 */
export function getDeadCode(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit);
  const rows = db
    .prepare(
      `SELECT d.id, d.path, d.reason, d.possible_dynamic_use, d.symbol_id,
              s.name AS symbol_name, s.kind AS symbol_kind, s.start_line, s.end_line,
              b.line_count, m.last_commit_at
       FROM metric_dead_code d
       LEFT JOIN raw_symbol s ON s.id = d.symbol_id
       LEFT JOIN raw_tree_entry e ON e.commit_sha = d.commit_sha AND e.path = d.path
       LEFT JOIN raw_blob b ON b.blob_sha = e.blob_sha
       LEFT JOIN metric_file m ON m.commit_sha = d.commit_sha AND m.path = d.path
       WHERE d.commit_sha = ?
       ORDER BY d.path, COALESCE(s.start_line, 0), d.id
       LIMIT ?`,
    )
    .all(commitSha, limit);
  const total = db.prepare('SELECT COUNT(*) AS n FROM metric_dead_code WHERE commit_sha = ?').get(commitSha).n;
  const findings = rows.map((r) => {
    const fileEnd = Math.max(1, r.line_count ?? 1);
    const startLine = r.start_line ?? 1;
    const endLine = r.end_line ?? fileEnd;
    return {
      id: r.id,
      path: r.path,
      reason: r.reason,
      symbolId: r.symbol_id,
      symbolName: r.symbol_name ?? null,
      symbolKind: r.symbol_kind ?? null,
      startLine,
      endLine,
      lines: endLine - startLine + 1,
      possibleDynamicUse: r.possible_dynamic_use !== 0,
      likely: true,
      lastCommitAt: r.last_commit_at ?? null,
    };
  });
  return { commitSha, available: hasMetrics(db, commitSha), total, findings };
}

// --- smells (Type Safety) ----------------------------------------------------------------

/** A filter value: one non-empty string or a list of them; anything else means "no filter". */
function filterList(value) {
  const list = Array.isArray(value) ? value : [value];
  const out = list.filter((v) => typeof v === 'string' && v !== '');
  return out.length ? out : null;
}

/**
 * Language smells (metric_smell), ordered by path then line, optionally
 * filtered by rule id and / or language (one value or a list each). `total`
 * counts the filtered findings; `rules` and `languages` are the unfiltered
 * facets (count descending), so the UI can offer every filter value.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{rule?: string|string[], language?: string|string[], limit?: number}} [options]
 */
export function getSmells(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit);
  const rules = filterList(options.rule);
  const languages = filterList(options.language);
  const where = ['commit_sha = ?'];
  const params = [commitSha];
  if (rules) {
    where.push(`rule_id IN (${rules.map(() => '?').join(', ')})`);
    params.push(...rules);
  }
  if (languages) {
    where.push(`language IN (${languages.map(() => '?').join(', ')})`);
    params.push(...languages);
  }
  const clause = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM metric_smell WHERE ${clause}`).get(...params).n;
  const findings = db
    .prepare(
      `SELECT id, path, line, language, rule_id, severity, message FROM metric_smell
       WHERE ${clause} ORDER BY path, line, rule_id, id LIMIT ?`,
    )
    .all(...params, limit)
    .map((r) => ({
      id: r.id,
      path: r.path,
      line: r.line,
      startLine: r.line,
      endLine: r.line,
      language: r.language,
      ruleId: r.rule_id,
      severity: r.severity,
      message: r.message,
    }));
  const ruleFacet = db
    .prepare('SELECT rule_id AS ruleId, COUNT(*) AS count FROM metric_smell WHERE commit_sha = ? GROUP BY rule_id')
    .all(commitSha)
    .sort(byCountThenKey('ruleId'));
  const languageFacet = db
    .prepare('SELECT language, COUNT(*) AS count FROM metric_smell WHERE commit_sha = ? GROUP BY language')
    .all(commitSha)
    .sort(byCountThenKey('language'));
  return {
    commitSha,
    available: hasMetrics(db, commitSha),
    filter: { rule: rules, language: languages },
    total,
    findings,
    rules: ruleFacet,
    languages: languageFacet,
  };
}

// --- docs & TODOs ------------------------------------------------------------------------

/**
 * The TODOs tab:
 *   - todos: every TODO / FIXME / HACK / XXX (path, line, tag, text) with its
 *     age from blame: the blamed commit, its author, authoredAt and ageDays
 *     (whole days to `nowSeconds`); all null when the file was not blamed;
 *   - tags: TODO rows per tag.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{nowSeconds?: number, limit?: number}} [options]  nowSeconds defaults to the wall clock
 */
export function getDocsTodos(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit);
  const now = Number.isFinite(options.nowSeconds) ? options.nowSeconds : Math.floor(Date.now() / 1000);
  const todos = db
    .prepare(
      `${TODO_AGE_CTE}
       SELECT t.path, t.line, t.tag, t.text, t.blame_sha, t.authored_at, t.committed_at, a.name AS author_name
       FROM todo_age t
       LEFT JOIN raw_commit c ON c.sha = t.blame_sha
       LEFT JOIN raw_author a ON a.id = c.author_id
       ORDER BY t.path, t.line
       LIMIT @limit`,
    )
    .all({ commitSha, limit })
    .map((r) => ({
      path: r.path,
      line: r.line,
      startLine: r.line,
      endLine: r.line,
      tag: r.tag,
      text: r.text,
      blameSha: r.blame_sha ?? null,
      authorName: r.author_name ?? null,
      authoredAt: r.authored_at ?? null,
      committedAt: r.committed_at ?? null,
      ageDays: todoAgeDays(r.authored_at, now),
    }));
  const tags = db
    .prepare(`${TODO_AGE_CTE} SELECT tag, COUNT(*) AS count FROM todo_age GROUP BY tag`)
    .all({ commitSha })
    .sort(byCountThenKey('tag'));
  return { commitSha, available: hasMetrics(db, commitSha), nowSeconds: now, todos, tags };
}

// --- tests -------------------------------------------------------------------------------

/**
 * Source files tested by inline tests (TSAFE-006, epic 40 §4.6): Rust files
 * with has_test = 1 whose stored text holds a rustTestRegions module (the
 * rule Transform's testMapping.js applies, TSAFE-004; no column stores why a
 * file is tested). A file whose text is not stored is not listed. By path;
 * startLine / endLine span the first test module, `modules` counts them.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {Array<{path: string, startLine: number, endLine: number, modules: number}>}
 */
export function getInlineTestedFiles(db, commitSha) {
  const out = [];
  const rows = db
    .prepare(
      `SELECT m.path, c.content
       FROM metric_file m
       JOIN raw_tree_entry e ON e.commit_sha = m.commit_sha AND e.path = m.path
       JOIN raw_blob_content c ON c.blob_sha = e.blob_sha
       WHERE m.commit_sha = ? AND m.has_test = 1 AND m.language = 'rust' AND c.content LIKE '%cfg%test%'
       ORDER BY m.path`,
    )
    .iterate(commitSha);
  for (const r of rows) {
    const regions = rustTestRegions(r.content);
    if (regions.length) out.push({ path: r.path, startLine: regions[0].startLine, endLine: regions[0].endLine, modules: regions.length });
  }
  return out;
}

/**
 * Source files without tests (metric_file.has_test = 0), by churn
 * descending: churn_commits, then churn_lines, unknown churn (no history)
 * last, then path. Each spans the whole file. Also the counts behind the
 * Tests tab tiles, and the files tested by inline tests (getInlineTestedFiles:
 * `inlineTestedFiles` all of them, `inlineTested` up to the limit).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{limit?: number}} [options]
 */
export function getUntestedFiles(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit);
  const files = db
    .prepare(
      `SELECT m.path, m.module_path, m.language, m.loc, m.churn_commits, m.churn_lines, m.last_commit_at, b.line_count
       FROM metric_file m
       LEFT JOIN raw_tree_entry e ON e.commit_sha = m.commit_sha AND e.path = m.path
       LEFT JOIN raw_blob b ON b.blob_sha = e.blob_sha
       WHERE m.commit_sha = ? AND m.has_test = 0
       ORDER BY m.churn_commits IS NULL, m.churn_commits DESC, m.churn_lines DESC, m.path
       LIMIT ?`,
    )
    .all(commitSha, limit)
    .map((r) => {
      const endLine = Math.max(1, r.line_count ?? 1);
      return {
        path: r.path,
        modulePath: r.module_path,
        language: r.language,
        loc: r.loc,
        churnCommits: r.churn_commits ?? null,
        churnLines: r.churn_lines ?? null,
        lastCommitAt: r.last_commit_at ?? null,
        startLine: 1,
        endLine,
        lines: r.line_count ?? 0,
      };
    });
  const c = db
    .prepare(
      `SELECT COALESCE(SUM(has_test = 0), 0) AS untested, COALESCE(SUM(has_test IS NOT NULL), 0) AS sources,
              COALESCE(SUM(is_test = 1), 0) AS tests
       FROM metric_file WHERE commit_sha = ?`,
    )
    .get(commitSha);
  const inline = getInlineTestedFiles(db, commitSha);
  return {
    commitSha,
    available: hasMetrics(db, commitSha),
    untestedFiles: c.untested,
    sourceFiles: c.sources,
    testFiles: c.tests,
    files,
    inlineTestedFiles: inline.length,
    inlineTested: inline.slice(0, limit),
  };
}
