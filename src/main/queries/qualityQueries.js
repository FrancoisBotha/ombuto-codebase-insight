// Read-only Code Quality queries for epic 7 (CQUAL-007, FR-047): the stat
// strip behind the tab count pills, and the Duplication, Dead Code, Type
// Safety (smells), Docs & TODOs and Tests tabs. Over metric_file,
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
// metric_* quality tables and gives them NULL todo_count / undocumented_exports
// / has_test, and TODOs are filtered on raw_blob.is_generated (TODO_AGE_CTE).
//
// Duplication token counts and similarity % are not stored (epic 7 §7); they
// are derived here from the instances' text in raw_blob_content:
//   - tokens (codeTokens): the instance's lines with comments removed
//     (maskSource; string contents are blanked too), split into identifiers /
//     numbers / single punctuation characters;
//   - tokenCount of a cluster is its longest instance's;
//   - similarity (tokenSimilarity) is the Dice coefficient over the raw token
//     multisets of an instance and the cluster's first instance, as a whole
//     percent. Fingerprints already match the code structure up to identifier
//     names and literal values, so this measures how much of the spelling is
//     shared too: 100 = an exact copy ("exact"), below 100 = renamed ("near").
//     A cluster's similarity is its lowest instance's.
//
// Without metrics (Transform not run) every query answers empty lists and
// zero counts with `available: false`, never an error.
import { TODO_AGE_CTE, todoAgeDays } from './todoAge.js';
import { maskSource } from '../../worker/transform/smellLexer.js';
import { SOURCE_LANGUAGES } from '../../worker/transform/testMapping.js';

/** Default and largest number of rows a list query returns. */
export const DEFAULT_QUALITY_LIMIT = 500;
export const MAX_QUALITY_LIMIT = 5000;

function clampLimit(value) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n)) return DEFAULT_QUALITY_LIMIT;
  return Math.min(MAX_QUALITY_LIMIT, Math.max(1, Math.floor(n)));
}

function hasMetrics(db, commitSha) {
  return db.prepare('SELECT 1 FROM metric_file WHERE commit_sha = ? LIMIT 1').get(commitSha) !== undefined;
}

const byCountThenKey = (key) => (a, b) => b.count - a.count || (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

// --- tokens and similarity -------------------------------------------------------------

const TOKEN_RE = /[A-Za-z_$][\w$]*|\d[\w.]*|[^\s\w]/g;

/**
 * The raw tokens of a piece of source text, comments removed (and string
 * contents blanked) where the language's comment syntax is known.
 *
 * @param {string} text
 * @param {string|null} language  raw_blob.language id
 * @returns {string[]}
 */
export function codeTokens(text, language) {
  if (typeof text !== 'string' || text === '') return [];
  const code = maskSource(text, language)?.code ?? text;
  return code.match(TOKEN_RE) ?? [];
}

/**
 * Dice similarity of two token lists as a whole percent (0..100); two empty
 * lists are identical.
 *
 * @param {string[]} a
 * @param {string[]} b
 * @returns {number}
 */
export function tokenSimilarity(a, b) {
  if (a.length === 0 && b.length === 0) return 100;
  const counts = new Map();
  for (const t of a) counts.set(t, (counts.get(t) ?? 0) + 1);
  let shared = 0;
  for (const t of b) {
    const n = counts.get(t) ?? 0;
    if (n > 0) {
      shared++;
      counts.set(t, n - 1);
    }
  }
  return Math.floor((200 * shared) / (a.length + b.length));
}

/**
 * Offsets at which each line of a text starts: line n (1-based) starts at
 * starts[n - 1]. A text with k newlines has k + 1 lines (the last may be
 * empty), matching text.split('\n').
 *
 * @param {string} text
 * @returns {number[]}
 */
function lineStarts(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/**
 * Lines start..end (1-based, inclusive) of a text, given its lineStarts;
 * the same string as text.split('\n').slice(start - 1, end).join('\n').
 */
function sliceLinesAt(text, starts, start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < 1) {
    // Not a real line range; keep the old split semantics exactly.
    return text.split('\n').slice(start - 1, end).join('\n');
  }
  const n = starts.length;
  if (start > n || end < start) return '';
  const from = starts[start - 1];
  const to = end >= n ? text.length : starts[end] - 1;
  return text.slice(from, to);
}

// --- stat strip --------------------------------------------------------------------------

/**
 * The Code Quality stat strip and the tab count pills (`counts`):
 *   - duplication: clusters, instances, duplicated lines (union of instance
 *     lines per file) of the total lines of programming-language files, and
 *     their share; pill = clusters;
 *   - deadCode: findings by reason and those flagged possible dynamic use; pill = findings;
 *   - smells: findings by severity; pill = findings;
 *   - docsTodos: TODO / FIXME / HACK / XXX rows and undocumented exports; pill = both;
 *   - tests: source files without tests, of all source files, test files and
 *     the test : source ratio; pill = untested files.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function getQualityStats(db, commitSha) {
  const available = hasMetrics(db, commitSha);

  const dup = db
    .prepare('SELECT COUNT(*) AS clusters, COALESCE(SUM(instance_count), 0) AS instances FROM metric_duplication_cluster WHERE commit_sha = ?')
    .get(commitSha);
  const ranges = new Map();
  for (const r of db
    .prepare('SELECT path, start_line, end_line FROM metric_duplication_instance WHERE commit_sha = ? ORDER BY path, start_line')
    .all(commitSha)) {
    let list = ranges.get(r.path);
    if (!list) ranges.set(r.path, (list = []));
    list.push([r.start_line, r.end_line]);
  }
  let duplicatedLines = 0;
  for (const list of ranges.values()) {
    let [s, e] = list[0];
    for (const [s2, e2] of list.slice(1)) {
      if (s2 <= e + 1) e = Math.max(e, e2);
      else {
        duplicatedLines += e - s + 1;
        [s, e] = [s2, e2];
      }
    }
    duplicatedLines += e - s + 1;
  }
  const placeholders = SOURCE_LANGUAGES.map(() => '?').join(', ');
  const totalLines =
    db
      .prepare(
        `SELECT COALESCE(SUM(b.line_count), 0) AS n
         FROM metric_file m
         JOIN raw_tree_entry e ON e.commit_sha = m.commit_sha AND e.path = m.path
         JOIN raw_blob b ON b.blob_sha = e.blob_sha
         WHERE m.commit_sha = ? AND b.is_generated = 0 AND m.language IN (${placeholders})`,
      )
      .get(commitSha, ...SOURCE_LANGUAGES).n ?? 0;

  const dead = db
    .prepare(
      `SELECT COUNT(*) AS count,
              COALESCE(SUM(reason = 'unreferenced_export'), 0) AS unreferenced_exports,
              COALESCE(SUM(reason = 'unimported_file'), 0) AS unimported_files,
              COALESCE(SUM(reason = 'unused_private'), 0) AS unused_privates,
              COALESCE(SUM(possible_dynamic_use <> 0), 0) AS dynamic
       FROM metric_dead_code WHERE commit_sha = ?`,
    )
    .get(commitSha);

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
      `SELECT COALESCE(SUM(undocumented_exports), 0) AS undocumented,
              COALESCE(SUM(undocumented_exports > 0), 0) AS undocumented_files,
              COALESCE(SUM(has_test = 0), 0) AS untested,
              COALESCE(SUM(has_test = 1), 0) AS tested,
              COALESCE(SUM(has_test IS NOT NULL), 0) AS sources,
              COALESCE(SUM(is_test = 1), 0) AS tests
       FROM metric_file WHERE commit_sha = ?`,
    )
    .get(commitSha);

  const duplication = {
    clusters: dup.clusters,
    instances: dup.instances,
    duplicatedLines,
    totalLines,
    share: totalLines > 0 ? duplicatedLines / totalLines : 0,
  };
  const deadCode = {
    count: dead.count,
    unreferencedExports: dead.unreferenced_exports,
    unimportedFiles: dead.unimported_files,
    unusedPrivates: dead.unused_privates,
    possibleDynamicUse: dead.dynamic,
  };
  const smellStats = { count: smells.count, bySeverity: { info: smells.info, warning: smells.warning, error: smells.error } };
  const docsTodos = {
    count: todos + files.undocumented,
    todos,
    undocumentedExports: files.undocumented,
    filesWithUndocumentedExports: files.undocumented_files,
  };
  const tests = {
    count: files.untested,
    untestedFiles: files.untested,
    testedFiles: files.tested,
    sourceFiles: files.sources,
    testFiles: files.tests,
    testToSourceRatio: files.sources > 0 ? files.tests / files.sources : null,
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

// --- duplication -------------------------------------------------------------------------

/**
 * Duplication clusters, largest first (line_count × instance_count, then
 * line_count, then cluster id), each with its instances (path, lines) and the
 * query-time tokenCount / similarity / kind described in the header.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{limit?: number}} [options]  clusters returned (default DEFAULT_QUALITY_LIMIT)
 */
export function getDuplication(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit);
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
    `SELECT i.path, i.start_line, i.end_line, e.blob_sha, b.language
     FROM metric_duplication_instance i
     LEFT JOIN raw_tree_entry e ON e.commit_sha = i.commit_sha AND e.path = i.path
     LEFT JOIN raw_blob b ON b.blob_sha = e.blob_sha
     WHERE i.commit_sha = ? AND i.cluster_id = ?
     ORDER BY i.path, i.start_line`,
  );
  const contentOf = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?');

  // Per-call blob cache: each distinct blob's text and line starts, read once
  // and dropped when this call returns (many instances share a few files).
  const blobs = new Map();
  const blobText = (blobSha) => {
    if (blobSha == null) return null;
    let entry = blobs.get(blobSha);
    if (entry === undefined) {
      const content = contentOf.get(blobSha)?.content ?? null;
      entry = content == null ? null : { content, starts: lineStarts(content) };
      blobs.set(blobSha, entry);
    }
    return entry;
  };
  const tokensOf = (r) => {
    const blob = blobText(r.blob_sha);
    return blob == null ? [] : codeTokens(sliceLinesAt(blob.content, blob.starts, r.start_line, r.end_line), r.language);
  };

  const clusters = clusterRows.map((cl) => {
    const rows = instancesOf.all(commitSha, cl.cluster_id);
    const tokens = rows.map(tokensOf);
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
  return { commitSha, available: hasMetrics(db, commitSha), total, clusters };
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
 * The Docs & TODOs tab:
 *   - todos: every TODO / FIXME / HACK / XXX (path, line, tag, text) with its
 *     age from blame: the blamed commit, its author, authoredAt and ageDays
 *     (whole days to `nowSeconds`); all null when the file was not blamed;
 *   - tags: TODO rows per tag;
 *   - undocumented: files with undocumented exports (metric_file
 *     undocumented_exports > 0), most first, with those exported symbols
 *     (has_doc = 0) and their lines; the file's range is its first
 *     undocumented symbol's.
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

  const fileRows = db
    .prepare(
      `SELECT m.path, m.module_path, m.undocumented_exports, e.blob_sha
       FROM metric_file m
       JOIN raw_tree_entry e ON e.commit_sha = m.commit_sha AND e.path = m.path
       WHERE m.commit_sha = ? AND m.undocumented_exports > 0
       ORDER BY m.undocumented_exports DESC, m.path
       LIMIT ?`,
    )
    .all(commitSha, limit);
  const symbolsOf = db.prepare(
    `SELECT name, kind, start_line, end_line FROM raw_symbol
     WHERE blob_sha = ? AND is_exported = 1 AND has_doc = 0
     ORDER BY start_line, id`,
  );
  const undocumented = fileRows.map((f) => {
    const symbols = symbolsOf.all(f.blob_sha).map((s) => ({ name: s.name, kind: s.kind, startLine: s.start_line, endLine: s.end_line }));
    return {
      path: f.path,
      modulePath: f.module_path,
      undocumentedExports: f.undocumented_exports,
      startLine: symbols[0]?.startLine ?? 1,
      endLine: symbols[0]?.endLine ?? 1,
      symbols,
    };
  });
  return { commitSha, available: hasMetrics(db, commitSha), nowSeconds: now, todos, tags, undocumented };
}

// --- tests -------------------------------------------------------------------------------

/**
 * Source files without tests (metric_file.has_test = 0), by churn
 * descending: churn_commits, then churn_lines, unknown churn (no history)
 * last, then path. Each spans the whole file. Also the counts behind the
 * Tests tab tiles.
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
  return {
    commitSha,
    available: hasMetrics(db, commitSha),
    untestedFiles: c.untested,
    sourceFiles: c.sources,
    testFiles: c.tests,
    files,
  };
}
