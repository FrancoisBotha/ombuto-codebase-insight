// Flow reach and chokepoints of a commit (FLOW-003, epic 27 FR-168 / FR-169,
// NFR-053 / NFR-054 / NFR-055). Pure: computeFlowReach works on plain rows;
// loadFlowReach reads them from insight.db for Transform and decides whether
// anything needs recomputing.
//
// Reach, per metric_entry_point:
//   call level    the entry point has a handler symbol and its file has at
//                 least one outgoing metric_call_edge. The call graph is
//                 walked forward from the handler twice: over strong edges
//                 only (STRONG_RESOLUTIONS: exact, import, typed_receiver)
//                 and over all edges (adds name_only). Every file either walk
//                 reaches gets a row, the entry file included; strong = 1
//                 when the strong walk reaches it, 0 when only name_only
//                 edges do. A strong edge behind a weak one stays weak.
//   import level  otherwise (top-level code, a language without call
//                 extraction, an inline handler): metric_import_edge is
//                 walked forward from the entry file. Every reached file is
//                 strong = 1, and approximate in metric_flow_file.
//
// Dominators: the entry point's strong reachable subgraph (for import level,
// the reached import graph) collapsed to files, a file edge for each strong
// call between reached functions in two different files, rooted at the
// entry file. Immediate dominators come from the iterative
// Cooper-Harvey-Kennedy algorithm ("A Simple, Fast Dominance Algorithm",
// 2001) over the reverse postorder of a DFS that takes successors in sorted
// order. dominated_files is the number of other files in the file's
// dominator subtree: every path from the entry file to them passes through
// it. Weak rows have dominated_files 0.
//
// A file is a chokepoint of an entry point when it is not the entry file and
// dominated_files >= CHOKEPOINT_SHARE x the entry point's strongly reached
// files other than the entry file (and at least 1). The entry file is left
// out of the share because it is trivially on every path.
//
// Aggregates per reached file (metric_flow_file): production entry points
// (every kind but test) reaching it strongly (reach_prod), reaching it at all
// (reach_prod_weak), test entry points reaching it strongly (reach_test),
// production entry points it is a chokepoint for (chokepoint_count), the
// reach_prod entry points by kind (by_kind, JSON with sorted keys), and
// approximate when any entry point, tests included, reaches it only at
// import level or only through weak edges.
//
// Determinism (NFR-053): entry points are processed by entry_id, adjacency
// lists are sorted by symbol id / path, and rows come out sorted by
// (entry_id, path) and path. Nothing depends on input row order.
//
// Incrementality (NFR-054): flowInputKey hashes exactly what the walk reads
// (the entry points, the call edges with their resolution and the import
// edges, over live files), so user entry points count through the entry
// points they resolve to. loadFlowReach keeps the commit's rows when its
// metric_flow_input key is unchanged, reuses another snapshot's rows with
// the same key, and recomputes otherwise.
import crypto from 'node:crypto';
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';

/** Share of an entry point's other reached files a file must dominate to be its chokepoint (FR-169). */
export const CHOKEPOINT_SHARE = 0.5;

/** metric_call_edge resolutions that count as strong reach; name_only is weak (NFR-055). */
export const STRONG_RESOLUTIONS = Object.freeze(new Set(['exact', 'import', 'typed_receiver']));

/** Bump when the rules above change, so stored input keys stop matching. */
export const FLOW_REACH_VERSION = 1;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byNumber = (a, b) => a - b;

/**
 * Immediate dominators of every node reachable from `root` (iterative
 * Cooper-Harvey-Kennedy). Successors are visited in the order `successorsOf`
 * returns them, so pass them sorted for a fixed traversal.
 *
 * @template T
 * @param {T} root
 * @param {(node: T) => Iterable<T>} successorsOf
 * @returns {Map<T, T>} node -> immediate dominator (the root maps to itself), in reverse postorder
 */
export function immediateDominators(root, successorsOf) {
  // Iterative DFS for the postorder and the predecessors of reachable nodes.
  const order = new Map(); // node -> postorder number
  const preds = new Map([[root, []]]);
  const postorder = [];
  const visited = new Set([root]);
  const stack = [{ node: root, succ: [...successorsOf(root)], i: 0 }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.i < top.succ.length) {
      const next = top.succ[top.i++];
      if (!preds.has(next)) preds.set(next, []);
      preds.get(next).push(top.node);
      if (!visited.has(next)) {
        visited.add(next);
        stack.push({ node: next, succ: [...successorsOf(next)], i: 0 });
      }
    } else {
      stack.pop();
      order.set(top.node, postorder.length);
      postorder.push(top.node);
    }
  }
  const rpo = postorder.reverse();
  const idom = new Map([[root, root]]);
  const intersect = (a, b) => {
    while (a !== b) {
      while (order.get(a) < order.get(b)) a = idom.get(a);
      while (order.get(b) < order.get(a)) b = idom.get(b);
    }
    return a;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of rpo) {
      if (node === root) continue;
      let next;
      for (const p of preds.get(node)) {
        if (!idom.has(p)) continue;
        next = next === undefined ? p : intersect(p, next);
      }
      if (next !== undefined && idom.get(node) !== next) {
        idom.set(node, next);
        changed = true;
      }
    }
  }
  return new Map(rpo.filter((n) => idom.has(n)).map((n) => [n, idom.get(n)]));
}

/** For each node, how many other nodes its dominator subtree holds. */
function dominatedCounts(idom, root) {
  const counts = new Map([...idom.keys()].map((n) => [n, 0]));
  // idom is in reverse postorder: a node comes after its dominator, so a
  // backwards pass sees every node before its dominator.
  const nodes = [...idom.keys()];
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (n === root) continue;
    const d = idom.get(n);
    counts.set(d, counts.get(d) + counts.get(n) + 1);
  }
  return counts;
}

function sortedSuccessors(map) {
  const out = new Map();
  for (const [k, set] of map) out.set(k, [...set].sort(cmp));
  return out;
}

function liveFilter(livePaths) {
  return livePaths ? (p) => livePaths.has(p) : () => true;
}

/**
 * Hash of everything the walk reads (NFR-054): order-independent.
 *
 * @param {{entries: Array<{entryId: string, kind: string, path: string, symbolId: number|null}>,
 *          callEdges: Array<{fromSymbolId: number, toSymbolId: number, fromPath: string, toPath: string, resolution: string}>,
 *          importEdges: Array<{fromPath: string, toPath: string}>, livePaths?: Set<string>|null}} input
 * @returns {string} sha1 hex
 */
export function flowInputKey({ entries = [], callEdges = [], importEdges = [], livePaths = null }) {
  const live = liveFilter(livePaths);
  const lines = [];
  for (const e of entries) {
    if (live(e.path)) lines.push(`e\t${e.entryId}\t${e.kind}\t${e.path}\t${e.symbolId ?? ''}`);
  }
  for (const e of callEdges) {
    if (live(e.fromPath) && live(e.toPath)) lines.push(`c\t${e.fromSymbolId}\t${e.toSymbolId}\t${e.resolution}\t${e.fromPath}\t${e.toPath}`);
  }
  for (const e of importEdges) {
    if (live(e.fromPath) && live(e.toPath)) lines.push(`i\t${e.fromPath}\t${e.toPath}`);
  }
  lines.sort(cmp);
  const hash = crypto.createHash('sha1');
  hash.update(`flow-reach v${FLOW_REACH_VERSION}\n`);
  for (const l of lines) hash.update(`${l}\n`);
  return hash.digest('hex');
}

/**
 * Reach, dominators and per-file aggregates for one commit.
 *
 * @param {object} input
 * @param {Array<{entryId: string, kind: string, path: string, symbolId: number|null}>} input.entries
 *        metric_entry_point rows
 * @param {Array<{fromSymbolId: number, toSymbolId: number, fromPath: string, toPath: string, resolution: string}>} input.callEdges
 * @param {Array<{fromPath: string, toPath: string}>} input.importEdges
 * @param {Set<string>|null} [input.livePaths]  files that may be reached (Epic 15); null = every file
 * @returns {{entryFiles: Array<{entryId: string, path: string, level: 'call'|'import', strong: 0|1, dominatedFiles: number}>,
 *            files: Array<{path: string, reachProd: number, reachProdWeak: number, reachTest: number,
 *                          chokepointCount: number, byKind: string, approximate: 0|1}>,
 *            stats: {entryPoints: number, callLevel: number, importLevel: number, entryFileRows: number,
 *                    files: number, chokepoints: number}}}
 */
export function computeFlowReach({ entries = [], callEdges = [], importEdges = [], livePaths = null }) {
  const live = liveFilter(livePaths);

  // Call graph: symbol -> sorted [{to, toPath, strong}].
  const callsFrom = new Map();
  const filesWithCalls = new Set();
  for (const e of callEdges) {
    if (!live(e.fromPath) || !live(e.toPath)) continue;
    if (!callsFrom.has(e.fromSymbolId)) callsFrom.set(e.fromSymbolId, []);
    callsFrom.get(e.fromSymbolId).push({
      from: e.fromSymbolId,
      fromPath: e.fromPath,
      to: e.toSymbolId,
      toPath: e.toPath,
      strong: STRONG_RESOLUTIONS.has(e.resolution),
    });
    filesWithCalls.add(e.fromPath);
  }
  for (const list of callsFrom.values()) list.sort((a, b) => a.to - b.to || cmp(a.toPath, b.toPath) || Number(b.strong) - Number(a.strong));

  // Import graph: path -> sorted targets.
  const importSets = new Map();
  for (const e of importEdges) {
    if (!live(e.fromPath) || !live(e.toPath) || e.fromPath === e.toPath) continue;
    if (!importSets.has(e.fromPath)) importSets.set(e.fromPath, new Set());
    importSets.get(e.fromPath).add(e.toPath);
  }
  const importsFrom = sortedSuccessors(importSets);

  /** Symbols reached from `start` over the edges `use` accepts, with the edges taken. */
  function walkCalls(start, use) {
    const seen = new Set([start]);
    const stack = [start];
    const taken = [];
    while (stack.length > 0) {
      const s = stack.pop();
      for (const e of callsFrom.get(s) ?? []) {
        if (!use(e)) continue;
        taken.push(e);
        if (!seen.has(e.to)) {
          seen.add(e.to);
          stack.push(e.to);
        }
      }
    }
    return taken;
  }

  /** Rows of one walk: [{path, strong, dominatedFiles}] sorted by path, and the level. */
  function reachOf(path, symbolId) {
    const fileSucc = new Map([[path, new Set()]]);
    const addFileEdge = (from, to) => {
      if (!fileSucc.has(from)) fileSucc.set(from, new Set());
      if (!fileSucc.has(to)) fileSucc.set(to, new Set());
      if (from !== to) fileSucc.get(from).add(to);
    };
    let level;
    const anyFiles = new Set();
    if (symbolId != null && filesWithCalls.has(path)) {
      level = 'call';
      for (const e of walkCalls(symbolId, (x) => x.strong)) addFileEdge(e.fromPath, e.toPath);
      for (const e of walkCalls(symbolId, () => true)) anyFiles.add(e.toPath);
    } else {
      level = 'import';
      const stack = [path];
      const seen = new Set([path]);
      while (stack.length > 0) {
        const from = stack.pop();
        for (const to of importsFrom.get(from) ?? []) {
          addFileEdge(from, to);
          if (!seen.has(to)) {
            seen.add(to);
            stack.push(to);
          }
        }
      }
    }
    const succ = sortedSuccessors(fileSucc);
    const idom = immediateDominators(path, (n) => succ.get(n) ?? []);
    const dominated = dominatedCounts(idom, path);
    const rows = [];
    for (const p of idom.keys()) rows.push({ path: p, strong: 1, dominatedFiles: dominated.get(p) });
    for (const p of anyFiles) if (!idom.has(p)) rows.push({ path: p, strong: 0, dominatedFiles: 0 });
    rows.sort((a, b) => cmp(a.path, b.path));
    const others = idom.size - 1;
    const chokepoints = new Set(
      rows.filter((r) => r.strong === 1 && r.path !== path && r.dominatedFiles > 0 && r.dominatedFiles >= CHOKEPOINT_SHARE * others).map((r) => r.path),
    );
    return { level, rows, chokepoints };
  }

  const cache = new Map();
  const entryFiles = [];
  const agg = new Map();
  const aggOf = (p) => {
    if (!agg.has(p)) agg.set(p, { path: p, reachProd: 0, reachProdWeak: 0, reachTest: 0, chokepointCount: 0, kinds: new Map(), approximate: 0 });
    return agg.get(p);
  };
  const stats = { entryPoints: 0, callLevel: 0, importLevel: 0, entryFileRows: 0, files: 0, chokepoints: 0 };
  const sorted = entries.filter((e) => live(e.path)).sort((a, b) => cmp(a.entryId, b.entryId));
  for (const e of sorted) {
    const key = `${e.symbolId ?? ''}\u0000${e.path}`;
    if (!cache.has(key)) cache.set(key, reachOf(e.path, e.symbolId ?? null));
    const { level, rows, chokepoints } = cache.get(key);
    stats.entryPoints++;
    if (level === 'call') stats.callLevel++;
    else stats.importLevel++;
    const isTest = e.kind === 'test';
    for (const r of rows) {
      entryFiles.push({ entryId: e.entryId, path: r.path, level, strong: r.strong, dominatedFiles: r.dominatedFiles });
      const a = aggOf(r.path);
      if (level === 'import' || r.strong === 0) a.approximate = 1;
      if (isTest) {
        if (r.strong === 1) a.reachTest++;
        continue;
      }
      a.reachProdWeak++;
      if (r.strong === 1) {
        a.reachProd++;
        a.kinds.set(e.kind, (a.kinds.get(e.kind) ?? 0) + 1);
      }
      if (chokepoints.has(r.path)) {
        a.chokepointCount++;
        stats.chokepoints++;
      }
    }
  }
  const files = [...agg.values()]
    .sort((a, b) => cmp(a.path, b.path))
    .map(({ kinds, ...a }) => ({
      path: a.path,
      reachProd: a.reachProd,
      reachProdWeak: a.reachProdWeak,
      reachTest: a.reachTest,
      chokepointCount: a.chokepointCount,
      byKind: JSON.stringify(Object.fromEntries([...kinds].sort((x, y) => cmp(x[0], y[0])))),
      approximate: a.approximate,
    }));
  stats.entryFileRows = entryFiles.length;
  stats.files = files.length;
  return { entryFiles, files, stats };
}

/**
 * Reads the commit's entry points and graphs and works out its flow reach,
 * unless the stored rows can be kept or reused (NFR-054). Needs the commit's
 * metric_file, metric_call_edge, metric_import_edge and metric_entry_point
 * rows, so Transform calls it after writing those. Writes nothing.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, isExcludedPath?: (path: string) => boolean}} options
 * @returns {{inputKey: string, entryPoints: number,
 *            mode: 'keep'|'reuse'|'compute', reusedFrom: string|null,
 *            entryFiles: object[]|null, files: object[]|null,
 *            counts: {entryFileRows: number, files: number}}}
 *          mode keep: this commit's rows already match (entryFiles / files null);
 *          reuse: rows copied from snapshot reusedFrom; compute: freshly computed.
 */
export function loadFlowReach(db, { commitSha, isExcludedPath = () => false }) {
  const livePaths = new Set(
    db
      .prepare(
        `SELECT m.path FROM metric_file m
           JOIN raw_tree_entry t ON t.commit_sha = m.commit_sha AND t.path = m.path
           JOIN raw_blob b ON b.blob_sha = t.blob_sha
          WHERE m.commit_sha = ? AND COALESCE(b.is_generated, 0) = 0`,
      )
      .pluck()
      .all(commitSha)
      .filter((p) => !isGeneratedPath(p) && !isExcludedPath(p)),
  );
  const entries = db
    .prepare('SELECT entry_id AS entryId, kind, path, symbol_id AS symbolId FROM metric_entry_point WHERE commit_sha = ?')
    .all(commitSha);
  const callEdges = db
    .prepare(
      `SELECT from_symbol_id AS fromSymbolId, to_symbol_id AS toSymbolId, from_path AS fromPath, to_path AS toPath, resolution
         FROM metric_call_edge WHERE commit_sha = ?`,
    )
    .all(commitSha);
  const importEdges = db
    .prepare('SELECT from_path AS fromPath, to_path AS toPath FROM metric_import_edge WHERE commit_sha = ?')
    .all(commitSha);
  const input = { entries, callEdges, importEdges, livePaths };
  const inputKey = flowInputKey(input);
  const entryPoints = entries.filter((e) => livePaths.has(e.path)).length;

  const countsOf = (sha) => ({
    entryFileRows: db.prepare('SELECT COUNT(*) FROM metric_flow_entry_file WHERE commit_sha = ?').pluck().get(sha),
    files: db.prepare('SELECT COUNT(*) FROM metric_flow_file WHERE commit_sha = ?').pluck().get(sha),
  });

  const own = db.prepare('SELECT input_key FROM metric_flow_input WHERE commit_sha = ?').pluck().get(commitSha);
  if (own === inputKey) {
    return { inputKey, entryPoints, mode: 'keep', reusedFrom: null, entryFiles: null, files: null, counts: countsOf(commitSha) };
  }

  // Another snapshot with the same inputs: the latest finished run first.
  const other = db
    .prepare(
      `SELECT i.commit_sha FROM metric_flow_input i
        WHERE i.input_key = ? AND i.commit_sha <> ?
        ORDER BY (SELECT max(r.id) FROM pipeline_run r WHERE r.commit_sha = i.commit_sha AND r.status = 'done') DESC,
                 i.commit_sha
        LIMIT 1`,
    )
    .pluck()
    .get(inputKey, commitSha);
  if (other) {
    const entryFiles = db
      .prepare(
        `SELECT entry_id AS entryId, path, level, strong, dominated_files AS dominatedFiles
           FROM metric_flow_entry_file WHERE commit_sha = ? ORDER BY entry_id, path`,
      )
      .all(other);
    const files = db
      .prepare(
        `SELECT path, reach_prod AS reachProd, reach_prod_weak AS reachProdWeak, reach_test AS reachTest,
                chokepoint_count AS chokepointCount, by_kind AS byKind, approximate
           FROM metric_flow_file WHERE commit_sha = ? ORDER BY path`,
      )
      .all(other);
    return {
      inputKey,
      entryPoints,
      mode: 'reuse',
      reusedFrom: other,
      entryFiles,
      files,
      counts: { entryFileRows: entryFiles.length, files: files.length },
    };
  }

  const out = computeFlowReach(input);
  return {
    inputKey,
    entryPoints,
    mode: 'compute',
    reusedFrom: null,
    entryFiles: out.entryFiles,
    files: out.files,
    counts: { entryFileRows: out.entryFiles.length, files: out.files.length },
  };
}
