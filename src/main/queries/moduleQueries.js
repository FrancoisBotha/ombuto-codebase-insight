// Read-only module structure queries for epic 6 (§8 Integration Impact): the
// Architecture Module Graph and its inspector (FR-037), the Files Dependencies
// tab and CYCLE badge (FR-038), and the Hotspots "Changes Together With" list
// (FR-040). Over metric_module / metric_module_edge / metric_cycle /
// metric_import_edge / metric_cochange (written by Transform,
// src/worker/stages/transform.js) for one analysed commit, plus the transform
// stage's import note for the unresolved-import share. Nothing writes.
//
// No data: before Transform has written the structure metrics for the commit
// (or when no insight.db exists yet; see the empty* builders, which main uses
// then), every query returns empty lists / nulls, never an error.
import { moduleOf } from '../../worker/transform/modules.js';
import { parseImportStats } from '../../worker/transform/importEdges.js';

/** Co-change partners returned when no (or a bad) limit is given. */
export const DEFAULT_COCHANGE_LIMIT = 10;

function requirePath(value, name = 'path') {
  if (typeof value !== 'string') throw new TypeError(`moduleQueries: ${name} must be a string`);
}

function clampLimit(limit, fallback) {
  if (limit === undefined || limit === null) return fallback;
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

const toModule = (r) => ({
  path: r.module_path,
  fileCount: r.file_count,
  loc: r.loc,
  fanIn: r.fan_in,
  fanOut: r.fan_out,
  instability: r.instability,
  busFactor: r.bus_factor,
  cycleId: r.cycle_id,
});

const MODULE_COLUMNS = 'module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id';

/** @param {string|null} commitSha */
export function emptyModuleGraph(commitSha) {
  return { commitSha, modules: [], edges: [], cycles: [], unresolvedImports: null };
}

/** @param {string|null} commitSha @param {string} modulePath */
export function emptyModuleDetail(commitSha, modulePath) {
  return { commitSha, path: modulePath, module: null, imports: [], importedBy: [] };
}

/** @param {string|null} commitSha @param {string} filePath */
export function emptyFileDependencies(commitSha, filePath) {
  return { commitSha, path: filePath, modulePath: null, inCycle: false, cycleId: null, imports: [], importers: [] };
}

/** @param {string|null} commitSha @param {string} filePath */
export function emptyCochange(commitSha, filePath) {
  return { commitSha, path: filePath, partners: [] };
}

/**
 * The unresolved-import share from the latest done transform stage for the
 * commit. Transform writes formatImportStats' note only when something did not
 * resolve; a done stage without it had no unresolved in-repo imports (share 0,
 * totals not recorded). Null when Transform has not finished for the commit.
 *
 * @returns {{resolved: number|null, unresolved: number, total: number|null, share: number} | null}
 */
function unresolvedImportShare(db, commitSha) {
  const stage = db
    .prepare(
      `SELECT s.error FROM pipeline_stage s JOIN pipeline_run r ON r.id = s.run_id
        WHERE r.commit_sha = ? AND s.stage = 'transform' AND s.status = 'done'
        ORDER BY r.id DESC LIMIT 1`,
    )
    .get(commitSha);
  if (!stage) return null;
  const stats = parseImportStats(stage.error);
  if (!stats) return { resolved: null, unresolved: 0, total: null, share: 0 };
  const total = stats.resolved + stats.unresolved;
  return { resolved: stats.resolved, unresolved: stats.unresolved, total, share: total > 0 ? stats.unresolved / total : 0 };
}

/** Import pairs listed behind one test-only module edge (getModuleDetail). */
export const TEST_ONLY_PAIR_LIMIT = 10;

/**
 * The module graph at the analysed commit: every module (ordered by path) with
 * file_count, loc, fan-in / fan-out, instability (null when both fans are 0),
 * bus factor (0 = no ownership data) and cycle id (null = not in a cycle); the
 * module edges (ordered by from, to) with import count, in_cycle and testOnly;
 * the cycles; and the unresolved-import share for the graph footer.
 *
 * A test-only edge (metric_module_edge.test_only = 1, epic 48 FR-235: every
 * import behind it has a test file at one end) is left out unless
 * options.includeTestOnly is true (FR-237).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{includeTestOnly?: boolean}} [options]  includeTestOnly default false
 * @returns {{commitSha: string,
 *            modules: Array<{path: string, fileCount: number, loc: number, fanIn: number, fanOut: number,
 *                            instability: number|null, busFactor: number, cycleId: number|null}>,
 *            edges: Array<{from: string, to: string, importCount: number, inCycle: boolean, testOnly: boolean}>,
 *            cycles: Array<{cycleId: number, moduleCount: number, edgeCount: number}>,
 *            unresolvedImports: {resolved: number|null, unresolved: number, total: number|null, share: number} | null}}
 */
export function getModuleGraph(db, commitSha, options = {}) {
  const includeTestOnly = options?.includeTestOnly === true;
  const modules = db
    .prepare(`SELECT ${MODULE_COLUMNS} FROM metric_module WHERE commit_sha = ? ORDER BY module_path`)
    .all(commitSha)
    .map(toModule);
  const edges = db
    .prepare(
      `SELECT from_module, to_module, import_count, in_cycle, test_only FROM metric_module_edge
        WHERE commit_sha = ?${includeTestOnly ? '' : ' AND test_only = 0'} ORDER BY from_module, to_module`,
    )
    .all(commitSha)
    .map((r) => ({
      from: r.from_module,
      to: r.to_module,
      importCount: r.import_count,
      inCycle: r.in_cycle === 1,
      testOnly: r.test_only === 1,
    }));
  const cycles = db
    .prepare('SELECT cycle_id, module_count, edge_count FROM metric_cycle WHERE commit_sha = ? ORDER BY cycle_id')
    .all(commitSha)
    .map((r) => ({ cycleId: r.cycle_id, moduleCount: r.module_count, edgeCount: r.edge_count }));
  if (modules.length === 0) return emptyModuleGraph(commitSha);
  return { commitSha, modules, edges, cycles, unresolvedImports: unresolvedImportShare(db, commitSha) };
}

/** A LIKE pattern for the paths under a module folder ('.' = every path). */
function folderPattern(modulePath) {
  if (modulePath === '.') return '%';
  return `${modulePath.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
}

/**
 * The (from file, to file) imports behind the module edge fromModule ->
 * toModule: metric_import_edge rows whose ends map (moduleOf, as Transform
 * maps them) to the two modules. Most imports first, then by from and to
 * path; at most `limit`.
 */
function importPairs(db, commitSha, fromModule, toModule, limit) {
  const pairs = [];
  const rows = db
    .prepare(
      `SELECT from_path, to_path, import_count FROM metric_import_edge
        WHERE commit_sha = ? AND from_path LIKE ? ESCAPE '\\' AND to_path LIKE ? ESCAPE '\\'
        ORDER BY import_count DESC, from_path, to_path`,
    )
    .iterate(commitSha, folderPattern(fromModule), folderPattern(toModule));
  for (const r of rows) {
    if (moduleOf(r.from_path) !== fromModule || moduleOf(r.to_path) !== toModule) continue;
    pairs.push({ from: r.from_path, to: r.to_path, importCount: r.import_count });
    if (pairs.length >= limit) break;
  }
  return pairs;
}

/**
 * One module's stats plus the modules it imports and the modules importing
 * it, each with the edge's import count, whether that edge is in a cycle, the
 * other module's cycle id and whether the edge is test-only (epic 48 FR-235);
 * most imports first, then by path. Test-only edges are always listed. For a
 * test-only edge, importPairs holds up to TEST_ONLY_PAIR_LIMIT (from file, to
 * file) imports behind it, naming the test files (FR-237); it is empty for a
 * production edge. `module` is null (and the lists empty) for an unknown
 * module.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} modulePath
 * @returns {{commitSha: string, path: string, module: object|null,
 *            imports: Array<{path: string, importCount: number, inCycle: boolean, cycleId: number|null, testOnly: boolean,
 *                            importPairs: Array<{from: string, to: string, importCount: number}>}>,
 *            importedBy: Array<{path: string, importCount: number, inCycle: boolean, cycleId: number|null, testOnly: boolean,
 *                               importPairs: Array<{from: string, to: string, importCount: number}>}>}}
 */
export function getModuleDetail(db, commitSha, modulePath) {
  requirePath(modulePath, 'module path');
  const row = db.prepare(`SELECT ${MODULE_COLUMNS} FROM metric_module WHERE commit_sha = ? AND module_path = ?`).get(commitSha, modulePath);
  if (!row) return emptyModuleDetail(commitSha, modulePath);

  const neighbours = (selfCol, otherCol) =>
    db
      .prepare(
        `SELECT e.${otherCol} AS path, e.import_count, e.in_cycle, e.test_only, m.cycle_id
           FROM metric_module_edge e
           LEFT JOIN metric_module m ON m.commit_sha = e.commit_sha AND m.module_path = e.${otherCol}
          WHERE e.commit_sha = ? AND e.${selfCol} = ?
          ORDER BY e.import_count DESC, e.${otherCol}`,
      )
      .all(commitSha, modulePath)
      .map((r) => {
        const testOnly = r.test_only === 1;
        const [from, to] = selfCol === 'from_module' ? [modulePath, r.path] : [r.path, modulePath];
        return {
          path: r.path,
          importCount: r.import_count,
          inCycle: r.in_cycle === 1,
          cycleId: r.cycle_id ?? null,
          testOnly,
          importPairs: testOnly ? importPairs(db, commitSha, from, to, TEST_ONLY_PAIR_LIMIT) : [],
        };
      });

  return {
    commitSha,
    path: modulePath,
    module: toModule(row),
    imports: neighbours('from_module', 'to_module'),
    importedBy: neighbours('to_module', 'from_module'),
  };
}

/**
 * One file's resolved imports and importers at the analysed commit (most
 * imports first, then by path), each with its module (metric_module's
 * folder-level module, see moduleOf) and whether that module is in a cycle;
 * plus the file's own module and whether it is in a cycle (the header CYCLE
 * badge). Empty lists, modulePath null, when Transform wrote no module graph.
 * A file of a folder without code (no metric_module row, epic 48 FR-236)
 * still gets its moduleOf folder, not in a cycle.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @returns {{commitSha: string, path: string, modulePath: string|null, inCycle: boolean, cycleId: number|null,
 *            imports: Array<{path: string, modulePath: string, importCount: number, inCycle: boolean}>,
 *            importers: Array<{path: string, modulePath: string, importCount: number, inCycle: boolean}>}}
 */
export function getFileDependencies(db, commitSha, filePath) {
  requirePath(filePath);
  const cycleOf = new Map(
    db
      .prepare('SELECT module_path, cycle_id FROM metric_module WHERE commit_sha = ?')
      .all(commitSha)
      .map((r) => [r.module_path, r.cycle_id]),
  );
  if (cycleOf.size === 0 || filePath === '') return emptyFileDependencies(commitSha, filePath);

  const withModule = (p, importCount) => {
    const modulePath = moduleOf(p);
    return { path: p, modulePath, importCount, inCycle: (cycleOf.get(modulePath) ?? null) !== null };
  };
  const imports = db
    .prepare(
      `SELECT to_path AS path, import_count FROM metric_import_edge
        WHERE commit_sha = ? AND from_path = ? ORDER BY import_count DESC, to_path`,
    )
    .all(commitSha, filePath)
    .map((r) => withModule(r.path, r.import_count));
  const importers = db
    .prepare(
      `SELECT from_path AS path, import_count FROM metric_import_edge
        WHERE commit_sha = ? AND to_path = ? ORDER BY import_count DESC, from_path`,
    )
    .all(commitSha, filePath)
    .map((r) => withModule(r.path, r.import_count));

  const modulePath = moduleOf(filePath);
  const cycleId = cycleOf.get(modulePath) ?? null;
  return { commitSha, path: filePath, modulePath, inCycle: cycleId !== null, cycleId, imports, importers };
}

/**
 * The top N files that change together with `filePath` over the history
 * window: co_commits, support, confidence (the coupling score) and
 * has_import_edge (false = hidden coupling, the NO IMPORT tag). Highest
 * confidence first, then most co-commits, then by path. Empty without history
 * or co-change rows.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @param {{limit?: number}} [options]  default DEFAULT_COCHANGE_LIMIT
 * @returns {{commitSha: string, path: string,
 *            partners: Array<{path: string, coCommits: number, support: number, confidence: number, hasImportEdge: boolean}>}}
 */
export function getCochangePartners(db, commitSha, filePath, options = {}) {
  requirePath(filePath);
  const limit = clampLimit(options?.limit, DEFAULT_COCHANGE_LIMIT);
  const partners = db
    .prepare(
      `SELECT CASE WHEN path_a = @path THEN path_b ELSE path_a END AS partner,
              co_commits, support, confidence, has_import_edge
         FROM metric_cochange
        WHERE commit_sha = @commitSha AND (path_a = @path OR path_b = @path)
        ORDER BY confidence DESC, co_commits DESC, partner
        LIMIT @limit`,
    )
    .all({ commitSha, path: filePath, limit })
    .map((r) => ({
      path: r.partner,
      coCommits: r.co_commits,
      support: r.support,
      confidence: r.confidence,
      hasImportEdge: r.has_import_edge === 1,
    }));
  return { commitSha, path: filePath, partners };
}
