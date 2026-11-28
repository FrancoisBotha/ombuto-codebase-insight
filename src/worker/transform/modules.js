// Module graph per commit (FR-036, epic 6): folder-level modules, the module
// dependency graph aggregated from metric_import_edge, fan-in / fan-out /
// instability / bus factor per module, and import cycles as strongly
// connected components. Edges that exist only because of test files are
// marked test-only and left out of cycles and fan-in / fan-out (epic 48
// FR-235). Only folders with source or test files are modules, and module
// size counts those files (FR-236). Feeds metric_module, metric_module_edge
// and metric_cycle. Pure: no I/O.
import { busFactor } from './ownership.js';

/**
 * Default module depth: a module is the folder made of the first
 * MODULE_DEPTH folders of a file's path (files in shallower folders belong to
 * their parent folder, root files to '.'). Two levels gives one module per
 * feature/package folder in the common layouts (`src/billing`,
 * `packages/api`, `lib/core`) instead of one giant `src` module at depth 1,
 * while deeper sub-folders roll up into their feature rather than splitting
 * the graph into hundreds of tiny nodes.
 */
export const MODULE_DEPTH = 2;

/**
 * metric_module.bus_factor when none of a module's files has ownership data
 * (history or blame unavailable, or nothing blamed) or no line of them is
 * human-owned (epic 46 FR-225). The column is NOT NULL; a real bus factor is
 * always at least 1, so 0 means "unknown or no human owner".
 */
export const MODULE_BUS_FACTOR_UNKNOWN = 0;

/**
 * The module a file belongs to: its first `depth` folders joined with '/',
 * fewer when the file is shallower, '.' for a root file.
 *
 * @param {string} filePath  repo-relative path, forward or back slashes
 * @param {number} [depth]
 * @returns {string}
 */
export function moduleOf(filePath, depth = MODULE_DEPTH) {
  if (typeof filePath !== 'string' || filePath === '') {
    throw new TypeError(`moduleOf: path must be a non-empty string (got ${JSON.stringify(filePath)})`);
  }
  const dirs = filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.')
    .slice(0, -1)
    .slice(0, depth);
  return dirs.length === 0 ? '.' : dirs.join('/');
}

/**
 * Strongly connected components with Tarjan's algorithm, run iteratively
 * with an explicit stack so deep graphs cannot overflow the call stack.
 *
 * @param {string[]} nodes
 * @param {Map<string, string[]>} adjacency  node -> successors (unknown successors are ignored)
 * @returns {string[][]}  components, in the order Tarjan completes them
 */
export function stronglyConnectedComponents(nodes, adjacency) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const components = [];
  let next = 0;

  for (const root of nodes) {
    if (index.has(root)) continue;
    // Each frame: [node, its successors, position of the next successor to visit].
    const work = [[root, adjacency.get(root) ?? [], 0]];
    index.set(root, next);
    low.set(root, next);
    next++;
    stack.push(root);
    onStack.add(root);

    while (work.length > 0) {
      const frame = work[work.length - 1];
      const [v, succ] = frame;
      if (frame[2] < succ.length) {
        const w = succ[frame[2]++];
        if (!adjacency.has(w)) continue;
        if (!index.has(w)) {
          index.set(w, next);
          low.set(w, next);
          next++;
          stack.push(w);
          onStack.add(w);
          work.push([w, adjacency.get(w) ?? [], 0]);
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v), index.get(w)));
        }
        continue;
      }
      // All successors done: close v.
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(v)));
      }
      if (low.get(v) === index.get(v)) {
        const component = [];
        let w;
        do {
          w = stack.pop();
          onStack.delete(w);
          component.push(w);
        } while (w !== v);
        components.push(component);
      }
    }
  }
  return components;
}

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * File roles (fileRole) that make a folder a module and count towards its
 * file_count, loc and bus factor (epic 48 FR-236).
 */
export const MODULE_CODE_ROLES = Object.freeze(['source', 'test']);

/** A file without a role counts as code (callers that do not classify files). */
const isCodeRole = (role) => role === undefined || role === null || MODULE_CODE_ROLES.includes(role);

/**
 * Builds the module graph of one commit.
 *
 * Modules are the moduleOf() folders of `files` (the analysed files at HEAD)
 * that hold at least one code file: role 'source' or 'test'
 * (MODULE_CODE_ROLES; a file without a role counts as code). A module's
 * fileCount, loc and bus factor count its code files only, so a lockfile,
 * manifest, docs, config, data, snapshot or generated file adds nothing
 * (epic 48 FR-236). File edges become module edges summing import_count;
 * edges inside one module, and edges to paths not in `files` or in a folder
 * without a module, are dropped. fan_in / fan_out count distinct other modules.
 * Instability is fan_out / (fan_in + fan_out), NULL when both are 0. The
 * module bus factor is the bus factor of the module's human-owned blamed lines
 * summed per identity across its files (owners whose `kind` is set and not
 * 'human' are left out, epic 46 FR-225), MODULE_BUS_FACTOR_UNKNOWN when none
 * are blamed or none is human-owned.
 * Only components of more than one module are cycles; cycle ids run 1..n in
 * order of each cycle's first module path. An edge is in_cycle when both ends
 * share a cycle id.
 *
 * A module edge is test-only (testOnly 1, epic 48 FR-235) when every file
 * edge behind it has a file of role 'test' (fileRole) at its from or to end.
 * Test-only edges are returned with their import_count, but cycles, cycle
 * ids, in_cycle, fan-in, fan-out and instability use the production edges
 * (testOnly 0) only, so a test-only edge is never in_cycle. A file without a
 * role counts as production.
 *
 * @param {{files: Array<{path: string, loc: number, role?: string, owners?: Array<{authorId: number, linesOwned: number, kind?: string}>}>,
 *          edges: Array<{fromPath: string, toPath: string, importCount: number}>,
 *          depth?: number}} input
 * @returns {{modules: Array<{modulePath: string, fileCount: number, loc: number, fanIn: number, fanOut: number,
 *                            instability: number|null, busFactor: number, cycleId: number|null}>,
 *            edges: Array<{fromModule: string, toModule: string, importCount: number, inCycle: 0|1, testOnly: 0|1}>,
 *            cycles: Array<{cycleId: number, moduleCount: number, edgeCount: number}>}}
 */
export function computeModuleGraph({ files, edges, depth = MODULE_DEPTH }) {
  const testPaths = new Set();
  const agg = new Map(); // module -> { fileCount, loc, lines: Map<authorId, lines> }
  for (const f of files) {
    if (f.role === 'test') testPaths.add(f.path);
    if (!isCodeRole(f.role)) continue;
    const m = moduleOf(f.path, depth);
    let a = agg.get(m);
    if (!a) agg.set(m, (a = { fileCount: 0, loc: 0, lines: new Map() }));
    a.fileCount++;
    a.loc += f.loc ?? 0;
    for (const o of f.owners ?? []) {
      if (o.kind !== undefined && o.kind !== 'human') continue; // bots and agents are never owners (FR-225)
      a.lines.set(o.authorId, (a.lines.get(o.authorId) ?? 0) + o.linesOwned);
    }
  }
  // Every file of a code module (a manifest or config file there too) maps to
  // it; files of folders without code have no module, so their edges drop.
  const moduleOfPath = new Map();
  for (const f of files) {
    const m = moduleOf(f.path, depth);
    if (agg.has(m)) moduleOfPath.set(f.path, m);
  }

  const edgeCounts = new Map(); // from -> Map<to, { importCount, production }>
  for (const e of edges) {
    const from = moduleOfPath.get(e.fromPath);
    const to = moduleOfPath.get(e.toPath);
    if (from === undefined || to === undefined || from === to) continue;
    let out = edgeCounts.get(from);
    if (!out) edgeCounts.set(from, (out = new Map()));
    let edge = out.get(to);
    if (!edge) out.set(to, (edge = { importCount: 0, production: false }));
    edge.importCount += e.importCount;
    if (!testPaths.has(e.fromPath) && !testPaths.has(e.toPath)) edge.production = true;
  }

  const modulePaths = [...agg.keys()].sort(byString);
  // All successors (stored edges) and production successors (the graph signals).
  const successors = new Map(modulePaths.map((m) => [m, [...(edgeCounts.get(m)?.keys() ?? [])].sort(byString)]));
  const adjacency = new Map(
    modulePaths.map((m) => [m, successors.get(m).filter((to) => edgeCounts.get(m).get(to).production)]),
  );

  const cycleOf = new Map();
  const cycleSets = stronglyConnectedComponents(modulePaths, adjacency)
    .filter((c) => c.length > 1)
    .map((c) => c.sort(byString))
    .sort((a, b) => byString(a[0], b[0]));
  cycleSets.forEach((c, i) => c.forEach((m) => cycleOf.set(m, i + 1)));

  const fanIn = new Map();
  const moduleEdges = [];
  const cycleEdgeCount = new Map();
  for (const from of modulePaths) {
    for (const to of successors.get(from)) {
      const { importCount, production } = edgeCounts.get(from).get(to);
      let inCycle = 0;
      if (production) {
        fanIn.set(to, (fanIn.get(to) ?? 0) + 1);
        const cycle = cycleOf.get(from);
        inCycle = cycle !== undefined && cycle === cycleOf.get(to) ? 1 : 0;
        if (inCycle) cycleEdgeCount.set(cycle, (cycleEdgeCount.get(cycle) ?? 0) + 1);
      }
      moduleEdges.push({ fromModule: from, toModule: to, importCount, inCycle, testOnly: production ? 0 : 1 });
    }
  }

  const modules = modulePaths.map((m) => {
    const a = agg.get(m);
    const fi = fanIn.get(m) ?? 0;
    const fo = adjacency.get(m).length;
    return {
      modulePath: m,
      fileCount: a.fileCount,
      loc: a.loc,
      fanIn: fi,
      fanOut: fo,
      instability: fi + fo === 0 ? null : fo / (fi + fo),
      busFactor: a.lines.size === 0 ? MODULE_BUS_FACTOR_UNKNOWN : busFactor(a.lines.values()),
      cycleId: cycleOf.get(m) ?? null,
    };
  });

  const cycles = cycleSets.map((c, i) => ({ cycleId: i + 1, moduleCount: c.length, edgeCount: cycleEdgeCount.get(i + 1) ?? 0 }));
  return { modules, edges: moduleEdges, cycles };
}
