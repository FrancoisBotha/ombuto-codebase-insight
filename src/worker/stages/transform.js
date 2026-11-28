// Stage 3, Transform (FR-012, Architecture §3). First increment: the function
// and file metrics epic 2 needs. Later epics add history, structure and
// quality metrics to this stage.
//
// For the analysed commit it:
//   1. writes one metric_function row per raw_function whose blob is in the
//      commit's tree: cyclomatic = decision_points + 1, cognitive copied from
//      raw_function.cognitive, band from the cut-offs in
//      src/worker/transform/complexityBands.js;
//   2. writes one metric_file row per analysed file (every non-binary
//      raw_tree_entry of the commit): module_path, language, loc (no blank or
//      comment lines, from raw_blob_content), function_count and
//      complexity_sum over the functions with no function or method ancestor
//      (SCORE-001), complexity_max over every function, and is_test from
//      path conventions (src/worker/transform/fileMetrics.js);
//   3. fills the history columns churn_commits, churn_lines, first_commit_at
//      and last_commit_at from raw_commit / raw_commit_file, following renames
//      (src/worker/transform/churn.js). When Extract history was skipped
//      (shallow or unreadable history) they stay NULL;
//   3a. before ownership, deletes and rewrites metric_author (not
//      commit-keyed): one row per raw_author row from resolveIdentities
//      (src/shared/history/authorIdentity.js) with each author's commit count
//      and the repository's alias list (ctx.authorAliases, default [];
//      src/worker/transform/authorIdentities.js, AUTHID-004, FR-224). With
//      history unavailable the table is left empty;
//   4. writes metric_ownership per (path, identity) for every blamed file
//      (raw_blame_range joined to raw_commit.author_id, grouped by step 3a's
//      metric_author.identity_id) and fills metric_file.author_count,
//      bus_factor, top_owner_id and top_owner_share over human identities
//      only; bot and agent rows are kept but are never the top owner, and a
//      file with no human-owned line has bus_factor 0 (AUTHID-005, FR-225;
//      src/worker/transform/ownership.js). commit_count is counted in the
//      same rename-following history walk as churn. Files not blamed, and
//      every file when history is unavailable, keep NULL ownership columns.
//      The same pass fills machine_lines (blamed lines whose author identity
//      is a bot or agent) and assisted_lines (blamed lines of a human commit
//      whose trailer block has an agent Co-authored-by trailer), NULL exactly
//      when the ownership columns are (AUTHID-006, FR-226;
//      src/worker/transform/machineAuthorship.js).
//      The same pass fills todo_count (raw_todo rows of the file's blob)
//      for files whose blob was parsed; unparsed files and generated /
//      vendored files keep NULL ("not analysed"), never a misleading zero
//      (CQUAL-005, FR-046). Exports without a doc comment are not counted
//      (DUPACC-008);
//   5. resolves every raw_import of the commit's files to repo files with the
//      per-language resolver registry (src/worker/transform/imports/) and
//      writes metric_import_edge (from_path, to_path, import_count). Imports
//      that resolve to no repo file are external and not stored. Resolved vs
//      unresolved counts for local-looking specifiers go out as
//      `stats.imports` on STAGE_COMPLETED and, when any are unresolved, as the
//      stage's warning note (src/worker/transform/importEdges.js) — no schema
//      change (MODST-001, FR-035). Ruby constant references resolve through
//      Zeitwerk naming inside detected Rails apps (RAILS-002,
//      src/worker/transform/imports/rubyConstants.js); their per-app resolved
//      and unresolved counts go out as `stats.rails` when the commit has a
//      Rails app, and with the app's rails raw_route / raw_route_skip counts
//      make up metric_rails_app, one row per detected app root (RAILS-003,
//      src/worker/transform/railsAppRecord.js). With those edges it then fills
//      metric_file.has_test: 1 when a test file maps to the source file by
//      naming convention (Rails spec / test paths inside those app roots,
//      RAILS-008) or imports it, or when a Rust source file holds an inline
//      #[cfg(test)] module (rustTestRegions, TSAFE-004), 0 otherwise, NULL for test, non-code,
//      generated and vendored files (src/worker/transform/testMapping.js,
//      where the mapping rules are documented; CQUAL-005, FR-046); and, for
//      Rust source files, metric_file.inline_test_modules plus the first
//      module's start / end lines (TSAFE-007);
//   6. builds the module graph from those edges (src/worker/transform/modules.js):
//      metric_module per folder-level module (folder at MODULE_DEPTH) that
//      holds a fileRole 'source' or 'test' file (STRAC-003, FR-236) with
//      file_count and loc of those code files, fan_in, fan_out, instability,
//      bus_factor (from the code files' human blame ownership,
//      MODULE_BUS_FACTOR_UNKNOWN without it or with no human owner) and
//      cycle_id; metric_module_edge between distinct modules with in_cycle
//      and test_only (every import behind it has a fileRole 'test' file at
//      one end); metric_cycle per strongly connected component of more than
//      one module. Cycles, fan-in / fan-out and instability use production
//      edges only (MODST-003, FR-036; STRAC-002, FR-235);
//   7. pairs the HEAD code files (fileRole 'source' or 'test', STRAC-006,
//      FR-238) that change together over the history window into
//      metric_cochange (co_commits, support, confidence, and has_import_edge
//      from step 5's edges). Commits above MAX_FILES_PER_COMMIT files or
//      without a code file are skipped and pairs below MIN_CO_COMMITS /
//      MIN_CONFIDENCE are not stored
//      (src/worker/transform/cochange.js, MODST-004, FR-039, NFR-011). No
//      history means no rows;
//   8. runs the per-language smell rules (src/worker/transform/smells.js) over
//      each analysed file's text and writes one metric_smell row per finding
//      (path, line, language, rule_id, severity, message). Generated and
//      vendored files (raw_blob.is_generated, or a generated/vendored path)
//      produce no smells (CQUAL-004, FR-045), nor does test code: a path
//      isTestPath accepts, or a Rust inline #[cfg(test)] module (TSAFE-003);
//   9. groups the commit's matching raw_fingerprint windows around verified
//      common token regions (src/worker/transform/duplication.js,
//      groupDuplication.js) and writes one metric_duplication_cluster row per
//      group (shared_tokens, line_count, instance_count), one
//      metric_duplication_instance row per occurrence (token/offset and line
//      spans), anchor/member metric_duplication_evidence rows and one
//      metric_duplication_analysis row (version, completeness), even when no
//      group survives. Detection goes through ix_raw_fingerprint_hash, never
//      pairwise over files; generated and vendored files are never instances;
//      cluster ids are deterministic but analysis-local (CQUAL-002, DUPACC-004,
//      FR-043, NFR-012);
//   10. detects likely dead code (src/worker/transform/deadCode.js) from the
//      commit's raw_symbol rows and step 5's per-import resolutions and writes
//      one metric_dead_code row per finding (path, symbol_id, reason,
//      possible_dynamic_use): unreferenced exports, unimported source files
//      (tests, entry points and config files excluded) and unused private
//      functions. Generated and vendored files produce no findings
//      (CQUAL-003, FR-044). Inside detected Rails app roots, framework-invoked
//      methods and files get possible_dynamic_use = 1 and initializers are
//      entry points (RAILS-007, src/worker/transform/railsFramework.js);
//   11. replays the commit's raw_sql_statement rows in path then line order
//      into the effective schema (src/worker/transform/sqlSchema.js, where the
//      replay rules are documented) and writes metric_sql_table,
//      metric_sql_column and metric_sql_relation, each row pointing at the
//      statement that last defined it. SQL files under generated or vendored
//      paths are left out. Statement, not-parsed and unresolved-key counts go
//      out as `stats.sql` when the commit has any SQL statements (CDIAG-002,
//      FR-107);
//   12. resolves the commit's raw_type_ref rows to repo type symbols through
//      the same file, then step 5's resolved imports, then the module
//      (src/worker/transform/typeEdges.js, where the resolution rules and the
//      mapping of embeds and field / return types to edge kinds are
//      documented) and writes metric_type_edge (extends, implements,
//      association) and metric_type_ref_count (resolved and external
//      references per module). Unresolved references are external: counted,
//      never stored as edges or guessed. Generated and vendored files are
//      left out. Counts go out as `stats.types` when the commit has any type
//      references (CDIAG-005, FR-110);
//   13. resolves the commit's raw_infra_link rows to raw_infra_node rows
//      (src/worker/transform/infraEdges.js, where the rules are documented)
//      and writes metric_infra_edge: compose depends_on, named volumes and
//      networks, Kubernetes Service selectors to Deployments / StatefulSets,
//      Ingress backends to Services and workload config references to
//      ConfigMaps / Secrets. Links that resolve to nothing are unresolved
//      rows. Generated and vendored files are left out. File, unparsed-file,
//      node, link, edge and unresolved counts go out as `stats.infra` when the
//      commit has any infrastructure rows (CDIAG-006, FR-111);
//   14. resolves the commit's raw_call rows to repo functions
//      (src/worker/transform/callEdges.js, where the resolution rules are
//      documented) through the same file, step 5's resolved imports, this /
//      self members, step 12's type edges with declared field and return
//      types, and static or qualified calls, and writes metric_call_edge
//      (with the resolution kind), metric_call_external (calls into external
//      packages, by package), metric_call_count (calls per function, the
//      unresolved ones included) and metric_call_file (what each file's
//      resolution read). A file whose blob, imports, module and recorded
//      facts are unchanged since the latest earlier snapshot keeps that
//      snapshot's rows instead of being resolved again (NFR-037). Generated
//      and vendored files are left out. Counts go out as `stats.calls` when
//      the commit has any call sites (CALLG-003, FR-129);
//   15. builds the commit's state machines (src/worker/transform/stateMachines.js,
//      where the grouping, the NFR-039 threshold and the state sources are
//      documented) and writes metric_state_machine and metric_state_transition:
//      declared machines from raw_state_machine / raw_state_transition
//      (inferred = 0) and machines inferred from raw_status_assignment per enum
//      and field (inferred = 1), with states with no incoming or outgoing
//      transition listed in isolated_states. Generated and vendored files are
//      left out. Counts go out as `stats.stateMachines` when the commit has any
//      declared machine or status assignment (STAPI-003, FR-137).
//   16. matches the commit's raw_openapi_operation rows to its raw_route rows
//      by method and normalised path ({id}, :id and <id> alike), under each
//      spec file's servers / basePath prefixes, then bare
//      (src/worker/transform/routeDocs.js, where the rules are documented),
//      and writes metric_route_doc: each route documented or undocumented,
//      and each operation no route matches declared_not_found. Nothing is
//      written unless the commit has a parsed OpenAPI file. Generated and
//      vendored files are left out. File (parsed, too large, unparsed),
//      remote $ref, operation and match counts go out as `stats.openapi`
//      when the commit has any OpenAPI file (STAPI-007, FR-142, NFR-040).
//   17. combines the commit's entry points (src/worker/transform/entryPoints.js,
//      where the rules are documented) into metric_entry_point: program mains
//      from raw_entry_point (package.json entries resolved to their files;
//      Rails initializers kept inside step 5a's app roots, plus the Rails
//      job, mailer and channel entry points from superclass chains),
//      HTTP routes from raw_route, the run's user entry points
//      (ctx.userEntryPoints, the repo's "Entry points" setting), test
//      functions in step 2's is_test files, and the public API fallback
//      (exported functions and methods with no caller in the repo that no
//      other entry point reaches, capped at PUBLIC_API_CAP, largest by reach
//      kept). Writes metric_entry_point_cap (the public API cap) and
//      metric_entry_point_user (how each user entry point resolved; unknown
//      ones are kept as unresolved). Excluded (ctx.isExcluded), generated and
//      vendored files give no entry points. User entry points are not part of
//      any rebuild key, so changing them only changes these rows. Counts go
//      out as `stats.entryPoints` (FLOW-002, FR-167).
//   18. walks the call graph (strong edges, then all edges) or, for entry
//      points with no handler or no outgoing call edge, the import graph from
//      each of step 17's entry points, and computes file-level dominators and
//      chokepoints (src/worker/transform/flowReach.js, where the rules are
//      documented) into metric_flow_entry_file, metric_flow_file and
//      metric_flow_input. Recomputed only when the entry points, call edges
//      or import edges changed (metric_flow_input.input_key): an unchanged
//      key keeps the rows, another snapshot with the same key has its rows
//      copied. Counts and timing go out as `stats.flowReach` (FLOW-003,
//      FR-168, FR-169, NFR-054).
//   19. ranks the commit's raw_security_match rows by the evidence ladder
//      (src/worker/transform/securityFindings.js, where the rules are
//      documented) into metric_security_finding: the argument's evidence
//      kind, step 18's reach of the enclosing function from production entry
//      points (entry_points_reached, reach call | import | none) and a
//      sanitiser one step down. Literal matches are dropped unless the rule
//      asks for literals; inline-suppressed matches are kept with
//      suppressed = 1, suppression inline, and findings a repo suppression
//      rule matches (ctx.securitySuppressions, the repo's "Suppressions"
//      setting: rule id and optional path glob, SECF-008) with suppressed = 1,
//      suppression repo; changing the rules re-matches no blob. Excluded, generated and vendored files give no rows.
//      Counts go out as `stats.security` when the commit has any matches
//      (SECF-007, FR-175, FR-177).
//   20. turns the commit's raw_antipattern_match rows into
//      metric_antipattern_finding (src/worker/transform/antipatternFindings.js,
//      where the rules are documented): rule fields, maturity, confidence,
//      step 18's reach, a line-independent fingerprint, the production-only
//      filter (test, generated, vendored, minified and fixtures / examples /
//      samples / scripts / migrations / e2e / demos / benchmarks / mocks /
//      testdata / docs paths give no rows), inline and repo suppression
//      (ctx.antipatternSuppressions) and the per-rule noise budget. A
//      construct step 19 also reported as a security finding keeps only the
//      security finding. Dismissals are not applied: readers apply them.
//      Counts go out as `stats.antipatterns` when the commit has any matches
//      (XLAP-009, FR-207).
//
// Reads raw_* only; never re-parses. Writes are idempotent: metric_file,
// metric_ownership, metric_import_edge, metric_module, metric_module_edge,
// metric_cycle, metric_cochange, metric_smell, metric_duplication_cluster,
// metric_duplication_instance, metric_dead_code, metric_sql_*, metric_type_*, metric_infra_edge, metric_call_*, metric_state_*, metric_route_doc, metric_entry_point*, metric_flow_*, metric_security_finding and metric_antipattern_finding rows for the commit
// are replaced wholesale, metric_author is rewritten whole and
// metric_function rows are upserted
// by symbol id (Extract files replaces a blob's symbols, which cascades its old
// metric_function rows away), so a re-run for the same commit leaves the same
// rows. The stage runner wraps `run` in one transaction.
import { bandOf, cyclomaticOf } from '../transform/complexityBands.js';
import { countLoc, isTestPath, modulePathOf } from '../transform/fileMetrics.js';
import { historyAvailable, loadFileChurn } from '../transform/churn.js';
import { writeAuthorIdentities } from '../transform/authorIdentities.js';
import { authorCommitCounter, computeFileOwnership, loadAuthorIdentities, loadBlameLines } from '../transform/ownership.js';
import { computeMachineLines, loadBlameCommitLines } from '../transform/machineAuthorship.js';
import { formatImportStats, resolveImportEdges } from '../transform/importEdges.js';
import { computeModuleGraph } from '../transform/modules.js';
import { loadCochange } from '../transform/cochange.js';
import { detectSmells } from '../transform/smells.js';
import { mapTestsToSources } from '../transform/testMapping.js';
import { rustTestRegions } from '../transform/rustTestRegions.js';
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';
import { fileRole } from '../../shared/files/fileRoles.js';
import { loadDuplicationAnalysis, persistDuplicationAnalysis } from '../transform/duplication.js';
import { detectDeadCode } from '../transform/deadCode.js';
import { loadSqlSchema } from '../transform/sqlSchema.js';
import { loadTypeEdges } from '../transform/typeEdges.js';
import { loadInfraEdges } from '../transform/infraEdges.js';
import { loadCallEdges } from '../transform/callEdges.js';
import { MIN_INFERRED_TRANSITIONS, loadStateMachines } from '../transform/stateMachines.js';
import { loadRouteDocs } from '../transform/routeDocs.js';
import { loadEntryPoints } from '../transform/entryPoints.js';
import { loadFlowReach } from '../transform/flowReach.js';
import { loadRailsApps } from '../transform/railsAppRecord.js';
import { detectRailsApps } from '../transform/imports/railsApps.js';
import { railsCallbackMethodNames } from '../transform/railsCallbacks.js';
import { loadSecurityFindings } from '../transform/securityFindings.js';
import { loadAntipatternFindings } from '../transform/antipatternFindings.js';
import { writeEgress } from '../transform/egress.js';

const NO_HISTORY = Object.freeze({ churnCommits: null, churnLines: null, firstCommitAt: null, lastCommitAt: null });
const NO_OWNERSHIP = Object.freeze({ owners: [], authorCount: null, busFactor: null, topOwnerId: null, topOwnerShare: null });
const NO_MACHINE_LINES = Object.freeze({ machineLines: null, assistedLines: null });

/**
 * Runs the Transform stage for `ctx.commitSha` inside the transaction the
 * stage runner opened. Returns the number of rows written (metric_function +
 * metric_file + metric_author + metric_ownership + metric_import_edge + metric_module +
 * metric_module_edge + metric_cycle + metric_cochange + metric_smell +
 * metric_duplication_cluster + metric_duplication_instance + metric_dead_code +
 * metric_sql_table + metric_sql_column + metric_sql_relation + metric_type_edge +
 * metric_type_ref_count + metric_infra_edge + metric_call_edge + metric_call_external + metric_call_count +
 * metric_call_file + metric_state_machine + metric_state_transition + metric_route_doc + metric_entry_point +
 * metric_entry_point_cap + metric_entry_point_user + metric_flow_entry_file + metric_flow_file +
 * metric_flow_input + metric_security_finding + metric_antipattern_finding), the import resolution, SQL schema, entry point,
 * type, infrastructure, call, state machine and OpenAPI stats, and a
 * warning note when some local-looking
 * imports did not resolve.
 * This is what the registered stage returns; runTransform is the row count only.
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string,
 *          runId?: number|null,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @returns {{rowsWritten: number, stats: {imports: {resolved: number, unresolved: number},
 *            sql?: {statements: number, unparsed: number, tables: number, columns: number,
 *                  relations: number, unresolvedRelations: number},
 *            types?: {refs: number, resolved: number, external: number},
 *            infra?: {files: number, unparsed: number, nodes: number, links: number, edges: number,
 *                     unresolved: number},
 *            calls?: {calls: number, resolved: number, external: number, unresolved: number, edges: number,
 *                     files: number, recomputedFiles: number, reusedFiles: number},
 *            stateMachines?: {declared: number, inferred: number, assignments: number, belowThreshold: number,
 *                             transitions: number}}, warning?: string}}
 */
export function transformCommit(ctx) {
  const { db, commitSha } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  if (typeof commitSha !== 'string' || commitSha === '') throw new Error('transform: commitSha is required');

  const q = {
    // nested = 1 when a function or method symbol is among the function's
    // ancestors (raw_symbol.parent_id walked through any intermediate symbol);
    // its decisions are already inside that ancestor's cyclomatic (SCORE-001).
    functionsInCommit: db.prepare(`
      WITH RECURSIVE
        fn AS (
          SELECT DISTINCT f.symbol_id, f.blob_sha, f.decision_points, f.cognitive
          FROM raw_function f
          JOIN raw_tree_entry t ON t.blob_sha = f.blob_sha
          WHERE t.commit_sha = ?),
        anc(symbol_id, ancestor_id) AS (
          SELECT fn.symbol_id, s.parent_id FROM fn JOIN raw_symbol s ON s.id = fn.symbol_id
          WHERE s.parent_id IS NOT NULL
          UNION
          SELECT anc.symbol_id, p.parent_id FROM anc JOIN raw_symbol p ON p.id = anc.ancestor_id
          WHERE p.parent_id IS NOT NULL)
      SELECT fn.symbol_id, fn.blob_sha, fn.decision_points, fn.cognitive,
             EXISTS (
               SELECT 1 FROM anc JOIN raw_symbol a ON a.id = anc.ancestor_id
               WHERE anc.symbol_id = fn.symbol_id AND a.kind IN ('function', 'method')) AS nested
      FROM fn
      ORDER BY fn.symbol_id`),
    upsertFunction: db.prepare(`
      INSERT INTO metric_function (symbol_id, cyclomatic, cognitive, band)
      VALUES (@symbolId, @cyclomatic, @cognitive, @band)
      ON CONFLICT(symbol_id) DO UPDATE SET
        cyclomatic = excluded.cyclomatic,
        cognitive = excluded.cognitive,
        band = excluded.band`),
    filesInCommit: db.prepare(`
      SELECT t.path, t.blob_sha, b.language, b.is_generated, b.parse_status, c.content,
             (SELECT count(*) FROM raw_todo td WHERE td.blob_sha = t.blob_sha) AS todo_count
      FROM raw_tree_entry t
      JOIN raw_blob b ON b.blob_sha = t.blob_sha
      LEFT JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
      WHERE t.commit_sha = ? AND b.is_binary = 0
      ORDER BY t.path`),
    deleteFiles: db.prepare('DELETE FROM metric_file WHERE commit_sha = ?'),
    insertFile: db.prepare(`
      INSERT INTO metric_file (
        commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max,
        churn_commits, churn_lines, first_commit_at, last_commit_at, author_count, bus_factor,
        top_owner_id, top_owner_share, todo_count, is_test, has_test, machine_lines, assisted_lines)
      VALUES (
        @commitSha, @path, @modulePath, @language, @loc, @functionCount, @complexitySum, @complexityMax,
        @churnCommits, @churnLines, @firstCommitAt, @lastCommitAt, @authorCount, @busFactor,
        @topOwnerId, @topOwnerShare, @todoCount, @isTest, NULL, @machineLines, @assistedLines)`),
    updateHasTest: db.prepare('UPDATE metric_file SET has_test = ? WHERE commit_sha = ? AND path = ?'),
    updateInlineTests: db.prepare(
      'UPDATE metric_file SET inline_test_modules = ?, inline_test_start_line = ?, inline_test_end_line = ? WHERE commit_sha = ? AND path = ?',
    ),
    deleteOwnership: db.prepare('DELETE FROM metric_ownership WHERE commit_sha = ?'),
    insertOwnership: db.prepare(`
      INSERT INTO metric_ownership (commit_sha, path, author_id, lines_owned, commit_count, share)
      VALUES (@commitSha, @path, @authorId, @linesOwned, @commitCount, @share)`),
    treePaths: db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path'),
    importsInCommit: db.prepare(`
      SELECT t.path, b.language, i.specifier, i.kind, i.imported_names
      FROM raw_tree_entry t
      JOIN raw_blob b ON b.blob_sha = t.blob_sha
      JOIN raw_import i ON i.blob_sha = t.blob_sha
      WHERE t.commit_sha = ?
      ORDER BY t.path, i.line, i.id`),
    textAt: db.prepare(`
      SELECT c.content FROM raw_tree_entry t
      JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
      WHERE t.commit_sha = ? AND t.path = ?`),
    deleteImportEdges: db.prepare('DELETE FROM metric_import_edge WHERE commit_sha = ?'),
    insertImportEdge: db.prepare(`
      INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count)
      VALUES (?, ?, ?, ?)`),
    deleteModules: db.prepare('DELETE FROM metric_module WHERE commit_sha = ?'),
    insertModule: db.prepare(`
      INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
      VALUES (@commitSha, @modulePath, @fileCount, @loc, @fanIn, @fanOut, @instability, @busFactor, @cycleId)`),
    deleteModuleEdges: db.prepare('DELETE FROM metric_module_edge WHERE commit_sha = ?'),
    insertModuleEdge: db.prepare(`
      INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle, test_only)
      VALUES (@commitSha, @fromModule, @toModule, @importCount, @inCycle, @testOnly)`),
    deleteCycles: db.prepare('DELETE FROM metric_cycle WHERE commit_sha = ?'),
    insertCycle: db.prepare(`
      INSERT INTO metric_cycle (commit_sha, cycle_id, module_count, edge_count)
      VALUES (@commitSha, @cycleId, @moduleCount, @edgeCount)`),
    deleteCochange: db.prepare('DELETE FROM metric_cochange WHERE commit_sha = ?'),
    insertCochange: db.prepare(`
      INSERT INTO metric_cochange (commit_sha, path_a, path_b, co_commits, support, confidence, has_import_edge)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    deleteSmells: db.prepare('DELETE FROM metric_smell WHERE commit_sha = ?'),
    insertSmell: db.prepare(`
      INSERT INTO metric_smell (commit_sha, path, line, language, rule_id, severity, message)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    symbolsInCommit: db.prepare(`
      SELECT s.id, t.path, s.kind, s.name, s.qualified_name, s.parent_id, s.is_exported, s.start_line, s.visibility
      FROM raw_symbol s
      JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha
      WHERE t.commit_sha = ?
      ORDER BY t.path, s.id`),
    rubyTypeRefsInCommit: db.prepare(`
      SELECT DISTINCT r.id, r.symbol_id AS symbolId, r.kind, r.target_name AS targetName
      FROM raw_tree_entry t
      JOIN raw_blob b ON b.blob_sha = t.blob_sha
      JOIN raw_type_ref r ON r.blob_sha = t.blob_sha
      WHERE t.commit_sha = ? AND b.language = 'ruby' AND r.kind IN ('extends', 'mixin')`),
    deleteDeadCode: db.prepare('DELETE FROM metric_dead_code WHERE commit_sha = ?'),
    insertDeadCode: db.prepare(`
      INSERT INTO metric_dead_code (commit_sha, path, symbol_id, reason, possible_dynamic_use)
      VALUES (?, ?, ?, ?, ?)`),
    deleteSqlTables: db.prepare('DELETE FROM metric_sql_table WHERE commit_sha = ?'),
    deleteSqlColumns: db.prepare('DELETE FROM metric_sql_column WHERE commit_sha = ?'),
    deleteSqlRelations: db.prepare('DELETE FROM metric_sql_relation WHERE commit_sha = ?'),
    insertSqlTable: db.prepare(`
      INSERT INTO metric_sql_table (commit_sha, table_name, schema_name, path, line, statement_id)
      VALUES (@commitSha, @name, @schema, @path, @line, @statementId)`),
    insertSqlColumn: db.prepare(`
      INSERT INTO metric_sql_column (commit_sha, table_name, column_name, position, data_type, is_primary_key,
        is_unique, is_not_null, path, line, statement_id)
      VALUES (@commitSha, @tableName, @name, @position, @type, @isPrimaryKey, @isUnique, @isNotNull, @path, @line, @statementId)`),
    insertSqlRelation: db.prepare(`
      INSERT INTO metric_sql_relation (commit_sha, relation_id, constraint_name, from_table, from_columns, to_table,
        to_columns, is_resolved, path, line, statement_id)
      VALUES (@commitSha, @relationId, @name, @fromTable, @fromColumns, @toTable, @toColumns, @isResolved, @path, @line, @statementId)`),
    deleteTypeEdges: db.prepare('DELETE FROM metric_type_edge WHERE commit_sha = ?'),
    deleteTypeRefCounts: db.prepare('DELETE FROM metric_type_ref_count WHERE commit_sha = ?'),
    insertTypeEdge: db.prepare(`
      INSERT INTO metric_type_edge (commit_sha, from_symbol_id, to_symbol_id, kind, ref_count, from_path, to_path, line)
      VALUES (@commitSha, @fromSymbolId, @toSymbolId, @kind, @refCount, @fromPath, @toPath, @line)`),
    insertTypeRefCount: db.prepare(`
      INSERT INTO metric_type_ref_count (commit_sha, module_path, ref_count, resolved_count, external_count)
      VALUES (@commitSha, @modulePath, @refCount, @resolvedCount, @externalCount)`),
    deleteInfraEdges: db.prepare('DELETE FROM metric_infra_edge WHERE commit_sha = ?'),
    insertInfraEdge: db.prepare(`
      INSERT INTO metric_infra_edge (commit_sha, edge_id, kind, from_node_id, to_node_id, target, is_resolved, from_path,
        to_path, line, link_id)
      VALUES (@commitSha, @edgeId, @kind, @fromNodeId, @toNodeId, @target, @isResolved, @fromPath, @toPath, @line, @linkId)`),
    deleteCallEdges: db.prepare('DELETE FROM metric_call_edge WHERE commit_sha = ?'),
    deleteCallExternals: db.prepare('DELETE FROM metric_call_external WHERE commit_sha = ?'),
    deleteCallCounts: db.prepare('DELETE FROM metric_call_count WHERE commit_sha = ?'),
    deleteCallFiles: db.prepare('DELETE FROM metric_call_file WHERE commit_sha = ?'),
    insertCallEdge: db.prepare(`
      INSERT INTO metric_call_edge (commit_sha, from_symbol_id, to_symbol_id, call_count, resolution, from_path, to_path, line, via)
      VALUES (@commitSha, @fromSymbolId, @toSymbolId, @callCount, @resolution, @fromPath, @toPath, @line, @via)`),
    insertCallExternal: db.prepare(`
      INSERT INTO metric_call_external (commit_sha, from_symbol_id, package, call_count, from_path, line)
      VALUES (@commitSha, @fromSymbolId, @package, @callCount, @fromPath, @line)`),
    insertCallCount: db.prepare(`
      INSERT INTO metric_call_count (commit_sha, symbol_id, path, call_count, resolved_count, external_count, unresolved_count)
      VALUES (@commitSha, @symbolId, @path, @callCount, @resolvedCount, @externalCount, @unresolvedCount)`),
    insertCallFile: db.prepare(`
      INSERT INTO metric_call_file (commit_sha, path, blob_sha, input_key, deps)
      VALUES (@commitSha, @path, @blobSha, @inputKey, @deps)`),
    deleteStateTransitions: db.prepare('DELETE FROM metric_state_transition WHERE commit_sha = ?'),
    deleteStateMachines: db.prepare('DELETE FROM metric_state_machine WHERE commit_sha = ?'),
    insertStateMachine: db.prepare(`
      INSERT INTO metric_state_machine (commit_sha, machine_id, inferred, kind, name, enum_name, field_name, initial_state,
        states, isolated_states, state_source, states_path, states_line, assignment_count, path, line)
      VALUES (@commitSha, @machineId, @inferred, @kind, @name, @enumName, @fieldName, @initialState,
        @states, @isolatedStates, @stateSource, @statesPath, @statesLine, @assignmentCount, @path, @line)`),
    insertStateTransition: db.prepare(`
      INSERT INTO metric_state_transition (commit_sha, machine_id, transition_id, inferred, source_state, target_state,
        label, label_kind, path, line)
      VALUES (@commitSha, @machineId, @transitionId, @inferred, @source, @target, @label, @labelKind, @path, @line)`),
    deleteRouteDocs: db.prepare('DELETE FROM metric_route_doc WHERE commit_sha = ?'),
    insertRouteDoc: db.prepare(`
      INSERT INTO metric_route_doc (commit_sha, status, method, path, route_id, route_file, openapi_operation_id, openapi_file)
      VALUES (@commitSha, @status, @method, @path, @routeId, @routeFile, @operationId, @specFile)`),
    deleteEntryPoints: db.prepare('DELETE FROM metric_entry_point WHERE commit_sha = ?'),
    deleteEntryPointCaps: db.prepare('DELETE FROM metric_entry_point_cap WHERE commit_sha = ?'),
    deleteEntryPointUsers: db.prepare('DELETE FROM metric_entry_point_user WHERE commit_sha = ?'),
    insertEntryPoint: db.prepare(`
      INSERT INTO metric_entry_point (commit_sha, entry_id, kind, rule, label, path, line, symbol_id, source, reach_files)
      VALUES (@commitSha, @entryId, @kind, @rule, @label, @path, @line, @symbolId, @source, @reachFiles)`),
    insertEntryPointCap: db.prepare(`
      INSERT INTO metric_entry_point_cap (commit_sha, source, cap_limit, candidates, kept)
      VALUES (@commitSha, @source, @capLimit, @candidates, @kept)`),
    insertEntryPointUser: db.prepare(`
      INSERT INTO metric_entry_point_user (commit_sha, spec, position, status, entry_id)
      VALUES (@commitSha, @spec, @position, @status, @entryId)`),
    deleteFlowEntryFiles: db.prepare('DELETE FROM metric_flow_entry_file WHERE commit_sha = ?'),
    deleteFlowFiles: db.prepare('DELETE FROM metric_flow_file WHERE commit_sha = ?'),
    deleteFlowInput: db.prepare('DELETE FROM metric_flow_input WHERE commit_sha = ?'),
    insertFlowEntryFile: db.prepare(`
      INSERT INTO metric_flow_entry_file (commit_sha, entry_id, path, level, strong, dominated_files)
      VALUES (@commitSha, @entryId, @path, @level, @strong, @dominatedFiles)`),
    insertFlowFile: db.prepare(`
      INSERT INTO metric_flow_file (commit_sha, path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate)
      VALUES (@commitSha, @path, @reachProd, @reachProdWeak, @reachTest, @chokepointCount, @byKind, @approximate)`),
    insertFlowInput: db.prepare(`
      INSERT INTO metric_flow_input (commit_sha, input_key, entry_points, entry_file_rows)
      VALUES (@commitSha, @inputKey, @entryPoints, @entryFileRows)`),
    deleteSecurityFindings: db.prepare('DELETE FROM metric_security_finding WHERE commit_sha = ?'),
    insertSecurityFinding: db.prepare(`
      INSERT INTO metric_security_finding (commit_sha, path, start_line, end_line, rule_id, language, cwe, owasp, severity,
        confidence, evidence, entry_points_reached, reach, symbol_id, suppressed, suppression)
      VALUES (@commitSha, @path, @startLine, @endLine, @ruleId, @language, @cwe, @owasp, @severity,
        @confidence, @evidence, @entryPointsReached, @reach, @symbolId, @suppressed, @suppression)`),
    deleteAntipatternFindings: db.prepare('DELETE FROM metric_antipattern_finding WHERE commit_sha = ?'),
    insertAntipatternFinding: db.prepare(`
      INSERT INTO metric_antipattern_finding (commit_sha, path, start_line, end_line, rule_id, theme, category, language,
        severity, maturity, confidence, evidence, entry_points_reached, reach, symbol_id, fingerprint, suppressed, suppression)
      VALUES (@commitSha, @path, @startLine, @endLine, @ruleId, @theme, @category, @language,
        @severity, @maturity, @confidence, @evidence, @entryPointsReached, @reach, @symbolId, @fingerprint, @suppressed, @suppression)`),
  };

  let rows = 0;

  // 1. metric_function, remembering per-blob totals for metric_file. The
  // count and sum cover only functions with no function or method ancestor
  // (a parent's cyclomatic already includes its nested functions, SCORE-001);
  // the max covers every function.
  progress({ done: 0, total: null, unit: 'functions', message: 'Computing function complexity' });
  const perBlob = new Map(); // blob_sha -> { count, sum, max }
  for (const f of q.functionsInCommit.all(commitSha)) {
    const cyclomatic = cyclomaticOf(f.decision_points);
    q.upsertFunction.run({ symbolId: f.symbol_id, cyclomatic, cognitive: f.cognitive, band: bandOf(cyclomatic) });
    rows++;
    const agg = perBlob.get(f.blob_sha) ?? { count: 0, sum: 0, max: 0 };
    if (!f.nested) {
      agg.count++;
      agg.sum += cyclomatic;
    }
    if (cyclomatic > agg.max) agg.max = cyclomatic;
    perBlob.set(f.blob_sha, agg);
  }

  // 2. metric_file, replaced wholesale for the commit.
  const files = q.filesInCommit.all(commitSha);
  const total = files.length;
  progress({ done: 0, total, unit: 'files', message: `Computing file metrics for ${total} files` });
  q.deleteFiles.run(commitSha);
  q.deleteOwnership.run(commitSha);
  // 3a. metric_author, rewritten whole before ownership is computed.
  progress({ done: 0, total, unit: 'files', message: 'Resolving author identities' });
  rows += writeAuthorIdentities(db, {
    historyAvailable: historyAvailable(db, commitSha, ctx.runId ?? null),
    aliases: Array.isArray(ctx.authorAliases) ? ctx.authorAliases : [],
  });
  progress({ done: 0, total, unit: 'files', message: 'Computing churn and ownership from history' });
  const blameLines = loadBlameLines(db, commitSha);
  const identities = loadAuthorIdentities(db);
  const authorCommits = authorCommitCounter(blameLines.keys());
  const churn = loadFileChurn(db, {
    commitSha,
    runId: ctx.runId ?? null,
    headPaths: files.map((f) => f.path),
    onTouch: authorCommits.onTouch,
  });
  // No history means no trustworthy ownership either: blame rows left by an
  // earlier run are not used.
  const ownershipOf = (path) => {
    if (churn === null) return NO_OWNERSHIP;
    const lines = blameLines.get(path);
    if (!lines) return NO_OWNERSHIP;
    const own = computeFileOwnership(lines, authorCommits.counts.get(path) ?? new Map(), identities);
    // Blamed but only by bots / agents: rows kept, bus factor 0, no top owner.
    return own.owners.length > 0 ? own : NO_OWNERSHIP;
  };
  // 4a. Machine-authored and agent-assisted lines (AUTHID-006, FR-226): NULL
  // exactly when ownership is (no history or no blame), else counts.
  const blameCommitLines = churn === null ? new Map() : loadBlameCommitLines(db, commitSha);
  const assistedCache = new Map();
  const machineOf = (path) => {
    const rows = blameCommitLines.get(path);
    if (!rows) return NO_MACHINE_LINES;
    return computeMachineLines(rows, identities, assistedCache);
  };
  progress({ done: 0, total, unit: 'files', message: `Computing file metrics for ${total} files` });
  const progressStep = Math.max(1, Math.floor(total / 100));
  const moduleFiles = []; // { path, loc, owners, role } for the module graph (step 6)
  let done = 0;
  for (const file of files) {
    const agg = perBlob.get(file.blob_sha) ?? { count: 0, sum: 0, max: 0 };
    const history = churn?.get(file.path) ?? NO_HISTORY;
    const own = ownershipOf(file.path);
    const machine = own === NO_OWNERSHIP ? NO_MACHINE_LINES : machineOf(file.path);
    const loc = countLoc(file.content ?? '', file.language);
    // Quality counts only for parsed, non-generated files (NULL = not analysed).
    const quality = file.parse_status === 'parsed' && !file.is_generated && !isGeneratedPath(file.path);
    const role = fileRole({ path: file.path, language: file.language, isGenerated: file.is_generated === 1 });
    moduleFiles.push({ path: file.path, loc, owners: own.owners, role });
    q.insertFile.run({
      commitSha,
      path: file.path,
      modulePath: modulePathOf(file.path),
      language: file.language,
      loc,
      functionCount: agg.count,
      complexitySum: agg.sum,
      complexityMax: agg.max,
      isTest: isTestPath(file.path) ? 1 : 0,
      churnCommits: history.churnCommits,
      churnLines: history.churnLines,
      firstCommitAt: history.firstCommitAt,
      lastCommitAt: history.lastCommitAt,
      authorCount: own.authorCount,
      busFactor: own.busFactor,
      topOwnerId: own.topOwnerId,
      topOwnerShare: own.topOwnerShare,
      todoCount: quality ? file.todo_count : null,
      machineLines: machine.machineLines,
      assistedLines: machine.assistedLines,
    });
    rows++;
    for (const o of own.owners) {
      q.insertOwnership.run({
        commitSha,
        path: file.path,
        authorId: o.authorId,
        linesOwned: o.linesOwned,
        commitCount: o.commitCount,
        share: o.share,
      });
      rows++;
    }
    done++;
    if (done % progressStep === 0 && done < total) {
      progress({ done, total, unit: 'files', message: `File metrics ${done} / ${total}` });
    }
  }
  progress({ done: total, total, unit: 'files', message: `Computed metrics for ${total} files` });

  // 5. metric_import_edge, replaced wholesale for the commit.
  progress({ done: total, total, unit: 'files', message: 'Resolving imports' });
  const parseNames = (json) => {
    if (json === null || json === undefined) return null;
    try {
      const names = JSON.parse(json);
      return Array.isArray(names) ? names : null;
    } catch {
      return null;
    }
  };
  const imports = q.importsInCommit.all(commitSha).map((r) => ({
    path: r.path,
    language: r.language,
    specifier: r.specifier,
    kind: r.kind,
    importedNames: parseNames(r.imported_names),
  }));
  const { edges, resolutions, stats, details: importDetails } = resolveImportEdges({
    paths: q.treePaths.pluck().all(commitSha),
    imports,
    readText: (p) => q.textAt.pluck().get(commitSha, p) ?? null,
  });
  q.deleteImportEdges.run(commitSha);
  for (const e of edges) {
    q.insertImportEdge.run(commitSha, e.fromPath, e.toPath, e.importCount);
    rows++;
  }
  progress({ done: total, total, unit: 'files', message: `Resolved ${edges.length} import edges` });

  // 5a. metric_rails_app, replaced wholesale: the per-commit Rails detection record.
  const railsApps = loadRailsApps(db, {
    commitSha,
    paths: q.treePaths.pluck().all(commitSha),
    readText: (p) => q.textAt.pluck().get(commitSha, p) ?? null,
    constantStats: importDetails?.rails ?? [],
  });
  rows += railsApps.length;
  // The app roots themselves, for the Rails callback edges and dead-code allowances (RAILS-006).
  const railsAppRoots = detectRailsApps({
    paths: q.treePaths.pluck().all(commitSha),
    readText: (p) => q.textAt.pluck().get(commitSha, p) ?? null,
  });

  // 5b. metric_file.has_test from test naming conventions, test imports and
  // Rust inline test modules (rustTestRegions, read once per Rust file). The
  // inline modules are stored on Rust source files (inline_test_*, TSAFE-007)
  // so readers never need the source text (NFR-044).
  const testFiles = files.map((f) => ({
    path: f.path,
    language: f.language,
    isGenerated: f.is_generated === 1,
    ...(f.language === 'rust' ? { inlineTestRegions: rustTestRegions(q.textAt.pluck().get(commitSha, f.path) ?? '') } : {}),
  }));
  const hasTest = mapTestsToSources({
    files: testFiles,
    importEdges: edges,
    railsAppRoots: railsApps.map((a) => a.appRoot),
  });
  for (const [path, value] of hasTest) {
    if (value !== null) q.updateHasTest.run(value, commitSha, path);
  }
  for (const f of testFiles) {
    if (!f.inlineTestRegions || hasTest.get(f.path) === null) continue;
    const first = f.inlineTestRegions[0];
    q.updateInlineTests.run(f.inlineTestRegions.length, first?.startLine ?? null, first?.endLine ?? null, commitSha, f.path);
  }

  // 6. metric_module, metric_module_edge and metric_cycle, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Building the module graph' });
  const graph = computeModuleGraph({ files: moduleFiles, edges });
  q.deleteModuleEdges.run(commitSha);
  q.deleteModules.run(commitSha);
  q.deleteCycles.run(commitSha);
  for (const m of graph.modules) {
    q.insertModule.run({ commitSha, ...m });
    rows++;
  }
  for (const e of graph.edges) {
    q.insertModuleEdge.run({ commitSha, ...e });
    rows++;
  }
  for (const c of graph.cycles) {
    q.insertCycle.run({ commitSha, ...c });
    rows++;
  }
  progress({
    done: total,
    total,
    unit: 'files',
    message: `Built ${graph.modules.length} modules, ${graph.edges.length} module edges, ${graph.cycles.length} cycles`,
  });

  // 7. metric_cochange, replaced wholesale for the commit.
  progress({ done: total, total, unit: 'files', message: 'Computing co-change pairs' });
  // Only source / test files are paired (STRAC-006, FR-238): HEAD files use
  // the role computed above (language and generated flag included), paths
  // gone before HEAD fall back to the role of the path alone.
  const roleAtHead = new Map(moduleFiles.map((f) => [f.path, f.role]));
  const pairs = loadCochange(db, {
    commitSha,
    runId: ctx.runId ?? null,
    headPaths: files.map((f) => f.path),
    importEdges: edges,
    roleOf: (path) => roleAtHead.get(path) ?? fileRole({ path }),
  });
  q.deleteCochange.run(commitSha);
  for (const p of pairs) {
    q.insertCochange.run(commitSha, p.pathA, p.pathB, p.coCommits, p.support, p.confidence, p.hasImportEdge);
    rows++;
  }
  progress({ done: total, total, unit: 'files', message: `Found ${pairs.length} co-change pairs` });

  // 8. metric_smell, replaced wholesale for the commit. Generated files and
  // test code (isTestPath, TSAFE-003) are not checked.
  progress({ done: total, total, unit: 'files', message: 'Checking language smell rules' });
  q.deleteSmells.run(commitSha);
  let smellCount = 0;
  for (const file of files) {
    if (file.is_generated || isTestPath(file.path)) continue;
    for (const s of detectSmells({ path: file.path, language: file.language, content: file.content })) {
      q.insertSmell.run(commitSha, file.path, s.line, s.language, s.ruleId, s.severity, s.message);
      smellCount++;
    }
  }
  rows += smellCount;
  progress({ done: total, total, unit: 'files', message: `Found ${smellCount} language smells` });

  // 9. metric_duplication_cluster and metric_duplication_instance, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Clustering duplicated code' });
  const duplication = loadDuplicationAnalysis(db, { commitSha });
  const { clusters, discovery } = duplication;
  rows += persistDuplicationAnalysis(db, commitSha, duplication);
  progress({ done: total, total, unit: 'files', message: `Found ${clusters.length} duplication clusters${discovery.status === 'incomplete' ? ' (incomplete discovery)' : ''}`, duplicationDiscovery: discovery });

  // 10. metric_dead_code, replaced wholesale for the commit.
  progress({ done: total, total, unit: 'files', message: 'Detecting likely dead code' });
  const deadCode = detectDeadCode({
    files: files.map((f) => ({ path: f.path, language: f.language, content: f.content, isGenerated: f.is_generated })),
    symbols: q.symbolsInCommit.all(commitSha).map((s) => ({
      id: s.id,
      path: s.path,
      kind: s.kind,
      name: s.name,
      qualifiedName: s.qualified_name,
      parentId: s.parent_id,
      isExported: s.is_exported,
      startLine: s.start_line,
      visibility: s.visibility,
    })),
    resolutions,
    paths: q.treePaths.pluck().all(commitSha),
    readText: (p) => q.textAt.pluck().get(commitSha, p) ?? null,
    // RAILS-006: methods Rails callbacks and validations name are possible dynamic use.
    callbackNamesOf: railsCallbackMethodNames({ apps: railsAppRoots, files }),
    typeRefs: railsApps.length > 0 ? q.rubyTypeRefsInCommit.all(commitSha) : [],
  });
  q.deleteDeadCode.run(commitSha);
  for (const d of deadCode) {
    q.insertDeadCode.run(commitSha, d.path, d.symbolId, d.reason, d.possibleDynamicUse);
    rows++;
  }
  progress({ done: total, total, unit: 'files', message: `Found ${deadCode.length} likely dead code findings` });

  // 11. metric_sql_table, metric_sql_column and metric_sql_relation, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Replaying SQL schema statements' });
  const schema = loadSqlSchema(db, { commitSha, isExcludedPath: isGeneratedPath });
  q.deleteSqlRelations.run(commitSha);
  q.deleteSqlColumns.run(commitSha);
  q.deleteSqlTables.run(commitSha);
  for (const t of schema.tables) {
    q.insertSqlTable.run({ commitSha, ...t });
    rows++;
  }
  for (const c of schema.columns) {
    q.insertSqlColumn.run({
      commitSha,
      ...c,
      isPrimaryKey: c.isPrimaryKey ? 1 : 0,
      isUnique: c.isUnique ? 1 : 0,
      isNotNull: c.isNotNull ? 1 : 0,
    });
    rows++;
  }
  for (const r of schema.relations) {
    q.insertSqlRelation.run({
      commitSha,
      ...r,
      fromColumns: JSON.stringify(r.fromColumns),
      toColumns: r.toColumns ? JSON.stringify(r.toColumns) : null,
      isResolved: r.isResolved ? 1 : 0,
    });
    rows++;
  }
  progress({
    done: total,
    total,
    unit: 'files',
    message: `Found ${schema.tables.length} SQL tables and ${schema.relations.length} foreign keys`,
  });

  // 12. metric_type_edge and metric_type_ref_count, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Resolving type references' });
  const types = loadTypeEdges(db, { commitSha, resolutions, isExcludedPath: isGeneratedPath });
  q.deleteTypeEdges.run(commitSha);
  q.deleteTypeRefCounts.run(commitSha);
  for (const e of types.edges) {
    q.insertTypeEdge.run({ commitSha, ...e });
    rows++;
  }
  for (const m of types.modules) {
    q.insertTypeRefCount.run({ commitSha, ...m });
    rows++;
  }
  progress({
    done: total,
    total,
    unit: 'files',
    message: `Resolved ${types.stats.resolved} of ${types.stats.refs} type references (${types.stats.external} external)`,
  });

  // 13. metric_infra_edge, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Resolving infrastructure links' });
  const infra = loadInfraEdges(db, { commitSha, isExcludedPath: isGeneratedPath });
  q.deleteInfraEdges.run(commitSha);
  for (const e of infra.edges) {
    q.insertInfraEdge.run({ commitSha, ...e, isResolved: e.isResolved ? 1 : 0 });
    rows++;
  }
  if (infra.stats.files > 0) {
    progress({
      done: total,
      total,
      unit: 'files',
      message: `Found ${infra.stats.nodes} infrastructure objects and ${infra.stats.edges} links (${infra.stats.unparsed} files not parsed)`,
    });
  }

  // 14. metric_call_edge, metric_call_external, metric_call_count and
  // metric_call_file, replaced wholesale (unchanged files reuse earlier rows).
  progress({ done: total, total, unit: 'files', message: 'Resolving call sites' });
  const callGraph = loadCallEdges(db, { commitSha, resolutions, typeEdges: types.edges, isExcludedPath: isGeneratedPath, railsApps: railsAppRoots });
  q.deleteCallEdges.run(commitSha);
  q.deleteCallExternals.run(commitSha);
  q.deleteCallCounts.run(commitSha);
  q.deleteCallFiles.run(commitSha);
  for (const e of callGraph.edges) {
    q.insertCallEdge.run({ commitSha, ...e, via: e.via ?? null });
    rows++;
  }
  for (const x of callGraph.externals) {
    q.insertCallExternal.run({ commitSha, ...x });
    rows++;
  }
  for (const c of callGraph.counts) {
    q.insertCallCount.run({ commitSha, ...c });
    rows++;
  }
  for (const f of callGraph.files) {
    q.insertCallFile.run({ commitSha, ...f });
    rows++;
  }
  if (callGraph.stats.calls > 0) {
    progress({
      done: total,
      total,
      unit: 'files',
      message: `Resolved ${callGraph.stats.resolved} of ${callGraph.stats.calls} calls (${callGraph.stats.external} external, ${callGraph.stats.unresolved} unresolved; ${callGraph.stats.recomputedFiles} of ${callGraph.stats.files} files recomputed)`,
    });
  }

  // 15. metric_state_machine and metric_state_transition, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Building state machines' });
  const stateMachines = loadStateMachines(db, { commitSha, isExcludedPath: isGeneratedPath });
  q.deleteStateTransitions.run(commitSha);
  q.deleteStateMachines.run(commitSha);
  for (const m of stateMachines.machines) {
    const inferred = m.inferred ? 1 : 0;
    q.insertStateMachine.run({
      commitSha,
      machineId: m.machineId,
      inferred,
      kind: m.kind,
      name: m.name,
      enumName: m.enumName,
      fieldName: m.fieldName,
      initialState: m.initialState,
      states: JSON.stringify(m.states),
      isolatedStates: JSON.stringify(m.isolatedStates),
      stateSource: m.stateSource,
      statesPath: m.statesPath,
      statesLine: m.statesLine,
      assignmentCount: m.assignmentCount,
      path: m.path,
      line: m.line,
    });
    rows++;
    m.transitions.forEach((t, i) => {
      q.insertStateTransition.run({ commitSha, machineId: m.machineId, transitionId: i + 1, inferred, ...t });
      rows++;
    });
  }
  const smStats = stateMachines.stats;
  if (smStats.declared + smStats.assignments > 0) {
    progress({
      done: total,
      total,
      unit: 'files',
      message: `Found ${smStats.declared} declared and ${smStats.inferred} inferred state machines (${smStats.belowThreshold} status fields below the ${MIN_INFERRED_TRANSITIONS}-assignment threshold)`,
    });
  }

  // 16. metric_route_doc, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Matching OpenAPI operations to routes' });
  const routeDocs = loadRouteDocs(db, { commitSha, isExcludedPath: isGeneratedPath });
  q.deleteRouteDocs.run(commitSha);
  for (const d of routeDocs.rows) {
    q.insertRouteDoc.run({ commitSha, ...d });
    rows++;
  }
  if (routeDocs.stats.files > 0) {
    const s = routeDocs.stats;
    progress({
      done: total,
      total,
      unit: 'files',
      message: `Matched ${s.operations} OpenAPI operations to routes: ${s.documented} documented, ${s.undocumented} undocumented, ${s.declaredNotFound} declared but not found (${s.tooLarge} files too large, ${s.unparsed} not parsed, ${s.remoteRefs} remote $refs skipped)`,
    });
  }

  // 17. metric_entry_point, metric_entry_point_cap and metric_entry_point_user, replaced wholesale.
  progress({ done: total, total, unit: 'files', message: 'Combining entry points' });
  const runExcluded = typeof ctx.isExcluded === 'function' ? ctx.isExcluded : () => false;
  const entryPoints = loadEntryPoints(db, {
    commitSha,
    userEntryPoints: Array.isArray(ctx.userEntryPoints) ? ctx.userEntryPoints : [],
    isExcludedPath: (p) => isGeneratedPath(p) || runExcluded(p),
    railsApps: railsApps.map((a) => ({ root: a.appRoot })),
  });
  q.deleteEntryPoints.run(commitSha);
  q.deleteEntryPointCaps.run(commitSha);
  q.deleteEntryPointUsers.run(commitSha);
  for (const e of entryPoints.entries) {
    q.insertEntryPoint.run({ commitSha, ...e });
    rows++;
  }
  q.insertEntryPointCap.run({ commitSha, ...entryPoints.cap });
  rows++;
  for (const u of entryPoints.user) {
    q.insertEntryPointUser.run({ commitSha, ...u });
    rows++;
  }
  const ep = entryPoints.stats;
  progress({
    done: total,
    total,
    unit: 'files',
    message:
      `Found ${ep.total} entry points (${ep.bySource.raw_entry_point} mains, ${ep.bySource.raw_route} HTTP routes, ` +
      `${ep.bySource.user} user, ${ep.bySource.test} tests, ${ep.bySource.public_api} public API` +
      `${ep.publicApiCapped ? ` of ${ep.publicApiCandidates}, capped` : ''}; ${ep.unresolvedUser} user entry points unresolved)`,
  });

  // 18. metric_flow_entry_file, metric_flow_file and metric_flow_input: kept
  // when the inputs are unchanged, else replaced wholesale. The row count is
  // the commit's rows either way, so a re-run reports the same total.
  progress({ done: total, total, unit: 'files', message: 'Walking flows from entry points' });
  const flowStarted = performance.now();
  const flow = loadFlowReach(db, { commitSha, isExcludedPath: (p) => isGeneratedPath(p) || runExcluded(p) });
  if (flow.mode !== 'keep') {
    q.deleteFlowEntryFiles.run(commitSha);
    q.deleteFlowFiles.run(commitSha);
    q.deleteFlowInput.run(commitSha);
    for (const r of flow.entryFiles) q.insertFlowEntryFile.run({ commitSha, ...r });
    for (const f of flow.files) q.insertFlowFile.run({ commitSha, ...f });
    q.insertFlowInput.run({ commitSha, inputKey: flow.inputKey, entryPoints: flow.entryPoints, entryFileRows: flow.counts.entryFileRows });
  }
  rows += flow.counts.entryFileRows + flow.counts.files + 1;
  const flowStats = {
    entryPoints: flow.entryPoints,
    entryFileRows: flow.counts.entryFileRows,
    files: flow.counts.files,
    recomputed: flow.mode === 'compute',
    reusedFrom: flow.reusedFrom,
    ms: Math.round(performance.now() - flowStarted),
  };
  progress({
    done: total,
    total,
    unit: 'files',
    message:
      `Flow reach: ${flowStats.entryPoints} entry points, ${flowStats.files} files reached` +
      (flow.mode === 'compute' ? '' : ' (unchanged inputs, reused)'),
  });

  // 19. metric_security_finding, replaced wholesale: the evidence ladder.
  progress({ done: total, total, unit: 'files', message: 'Ranking security findings' });
  const security = loadSecurityFindings(db, {
    commitSha,
    isExcludedPath: runExcluded,
    catalogues: ctx.securityCatalogues ?? null,
    suppressions: Array.isArray(ctx.securitySuppressions) ? ctx.securitySuppressions : [],
  });
  q.deleteSecurityFindings.run(commitSha);
  for (const f of security.findings) {
    q.insertSecurityFinding.run({ commitSha, ...f });
    rows++;
  }
  if (security.stats.matches > 0) {
    const s = security.stats;
    progress({
      done: total,
      total,
      unit: 'files',
      message:
        `Found ${s.findings} security findings (${s.byConfidence.high} high, ${s.byConfidence.medium} medium, ${s.byConfidence.low} low confidence; ` +
        `${s.reached} reached from entry points, ${s.suppressed} suppressed, ${s.droppedLiteral} literal matches dropped)`,
    });
  }

  // 20. metric_antipattern_finding, replaced wholesale.
  const antipatterns = loadAntipatternFindings(db, {
    commitSha,
    isExcludedPath: runExcluded,
    catalogue: ctx.antipatternCatalogue ?? null,
    securityFindings: security.findings,
    suppressions: Array.isArray(ctx.antipatternSuppressions) ? ctx.antipatternSuppressions : [],
  });
  q.deleteAntipatternFindings.run(commitSha);
  for (const f of antipatterns.findings) {
    q.insertAntipatternFinding.run({ commitSha, ...f });
    rows++;
  }
  if (antipatterns.stats.matches > 0) {
    const s = antipatterns.stats;
    progress({
      done: total,
      total,
      unit: 'files',
      message:
        `Found ${s.findings} anti-pattern findings (${s.reached} reached from entry points, ${s.suppressed} suppressed; ` +
        `${s.nonProduction} in non-production code and ${s.overlapSecurity} already security findings left out)`,
    });
  }

  // Egress needs the completed call graph, entry points and flow reach.
  progress({ done: total, total, unit: 'files', message: 'Building external service inventory' });
  rows += writeEgress(db, { commitSha, isExcludedPath: runExcluded });

  const result = { rowsWritten: rows, stats: { imports: stats } };
  if (security.stats.matches > 0) result.stats.security = security.stats;
  if (antipatterns.stats.matches > 0) result.stats.antipatterns = antipatterns.stats;
  if (importDetails?.rails?.length > 0) result.stats.rails = importDetails.rails;
  if (flowStats.entryPoints > 0) result.stats.flowReach = flowStats;
  if (ep.total + entryPoints.user.length > 0) result.stats.entryPoints = ep;
  if (schema.stats.statements > 0) result.stats.sql = schema.stats;
  if (types.stats.refs > 0) result.stats.types = types.stats;
  if (infra.stats.files > 0) result.stats.infra = infra.stats;
  if (callGraph.stats.files > 0) result.stats.calls = callGraph.stats;
  if (smStats.declared + smStats.assignments > 0) result.stats.stateMachines = smStats;
  if (routeDocs.stats.files > 0) result.stats.openapi = routeDocs.stats;
  if (stats.unresolved > 0) result.warning = formatImportStats(stats);
  return result;
}

/**
 * Runs the Transform stage and returns only the number of rows written.
 *
 * @param {Parameters<typeof transformCommit>[0]} ctx
 * @returns {number}
 */
export function runTransform(ctx) {
  return transformCommit(ctx).rowsWritten;
}

/** Registry entry for src/worker/stages/index.js. */
export const transformStage = Object.freeze({
  id: 'transform',
  label: 'Transform structure & history',
  run: (ctx) => transformCommit(ctx),
});
