// Graph builders over the Epic 06 structure metrics (CDIAG-007, FR-114):
// the module graph, a file's import neighbourhood and the co-change graph.
//
// Module graph (scope repo): metric_module / metric_module_edge /
// metric_cycle through getModuleGraph.
//   node  'module:<path>', ordered by path, ref the module, size its LOC;
//         attrs fileCount, loc, fanIn, fanOut, instability, cycleId, inCycle.
//   edge  'imports:<from>-><to>', weight the import count, attrs.inCycle and
//         attrs.testOnly. Test-only edges (epic 48 FR-235) are left out
//         unless options.includeTestOnly is true; Mermaid and PlantUML then
//         draw them dashed (FR-237). The card counts production edges.
//   notes imports_unresolved (Transform's unresolved in-repo imports).
//
// Import neighbourhood (scope file; options.hops 1 or 2): metric_import_edge
// walked both ways (imports and importers) from the file, `hops` steps.
//   node  'file:<path>', ordered by path, attrs hop (0 = the file) and
//         modulePath; size favours closer, then busier files, so over the
//         limit the file and its direct neighbours stay.
//   edge  every import edge between shown files, 'imports:<from>-><to>',
//         weight the import count.
//
// Co-change (scope file or module): metric_cochange pairs with at least one
// side in the scope.
//   node  'file:<path>', ordered by path, attrs isFocus and modulePath; size
//         favours the scope's own files, then the strongest coupling.
//   edge  'cochange:<a>-><b>' (path_a < path_b), weight the confidence,
//         attrs coCommits, support, confidence and noImport (the NO IMPORT
//         tag: no import edge between them).
// Paths outside the analysed tree or matching the exclusions are dropped.
import { moduleOf } from '../../../worker/transform/modules.js';
import { getModuleGraph } from '../../queries/moduleQueries.js';
import { note, plural, sourceAt, compareStrings, importHops, MAX_IMPORT_HOPS } from '../../../shared/diagrams/diagramModel.js';

const fileNode = (path, attrs, size) => ({
  id: `file:${path}`,
  label: path,
  kind: 'file',
  source: sourceAt(path, null),
  ref: { kind: 'file', path },
  size,
  attrs: { modulePath: moduleOf(path), ...attrs },
});

// --- module graph ------------------------------------------------------------------

function collectModuleGraph(ctx, _scope, options = {}) {
  const graph = getModuleGraph(ctx.db, ctx.commitSha, { includeTestOnly: options?.includeTestOnly === true });
  const elements = graph.modules.map((m) => ({
    id: `module:${m.path}`,
    label: m.path,
    kind: 'module',
    source: null,
    ref: { kind: 'module', path: m.path },
    size: m.loc,
    attrs: {
      fileCount: m.fileCount,
      loc: m.loc,
      fanIn: m.fanIn,
      fanOut: m.fanOut,
      instability: m.instability,
      cycleId: m.cycleId,
      inCycle: m.cycleId !== null,
    },
  }));
  const edges = graph.edges.map((e) => ({
    id: `imports:module:${e.from}->module:${e.to}`,
    from: `module:${e.from}`,
    to: `module:${e.to}`,
    kind: 'imports',
    weight: e.importCount,
    attrs: { inCycle: e.inCycle, testOnly: e.testOnly },
  }));
  const unresolved = graph.unresolvedImports?.unresolved ?? 0;
  return {
    title: 'Module graph',
    source: 'Module structure',
    elements,
    edges,
    notes: [note('imports_unresolved', unresolved, `${plural(unresolved, 'import')} unresolved`)],
    counts: { modules: elements.length, edges: edges.length, cycles: graph.cycles.length },
  };
}

export const moduleGraphBuilder = {
  collect: collectModuleGraph,
  cards(ctx) {
    const c = collectModuleGraph(ctx);
    if (c.elements.length === 0) return [];
    return [{ type: 'module_graph', scope: { kind: 'repo', path: null }, title: c.title, source: c.source, counts: c.counts }];
  },
};

// --- import neighbourhood ----------------------------------------------------------

function collectImportNeighbourhood(ctx, scope, options) {
  const hops = importHops(options.hops);
  const focus = scope.path;
  const result = (elements, edges) => ({
    title: `Imports of ${focus}`,
    source: focus,
    elements,
    edges,
    notes: [],
    counts: { files: elements.length, edges: edges.length },
  });
  if (!ctx.isIncluded(focus)) return result([], []);

  const outgoing = ctx.db.prepare('SELECT to_path AS path, import_count FROM metric_import_edge WHERE commit_sha = ? AND from_path = ?');
  const incoming = ctx.db.prepare('SELECT from_path AS path, import_count FROM metric_import_edge WHERE commit_sha = ? AND to_path = ?');
  const hopOf = new Map([[focus, 0]]);
  let frontier = [focus];
  for (let h = 1; h <= hops && frontier.length > 0; h++) {
    const next = [];
    for (const p of frontier) {
      for (const r of [...outgoing.all(ctx.commitSha, p), ...incoming.all(ctx.commitSha, p)]) {
        if (hopOf.has(r.path) || !ctx.isIncluded(r.path)) continue;
        hopOf.set(r.path, h);
        next.push(r.path);
      }
    }
    frontier = next.sort(compareStrings);
  }

  const edges = [];
  const degree = new Map();
  for (const p of hopOf.keys()) {
    for (const r of outgoing.all(ctx.commitSha, p)) {
      if (!hopOf.has(r.path)) continue;
      edges.push({
        id: `imports:file:${p}->file:${r.path}`,
        from: `file:${p}`,
        to: `file:${r.path}`,
        kind: 'imports',
        weight: r.import_count,
        source: sourceAt(p, null),
      });
      degree.set(p, (degree.get(p) ?? 0) + r.import_count);
      degree.set(r.path, (degree.get(r.path) ?? 0) + r.import_count);
    }
  }
  const elements = [...hopOf.entries()]
    .map(([p, hop]) => fileNode(p, { hop, isFocus: hop === 0 }, (MAX_IMPORT_HOPS + 1 - hop) * 1_000_000 + (degree.get(p) ?? 0)))
    .sort((a, b) => compareStrings(a.id, b.id));
  return result(elements, edges);
}

export const importNeighbourhoodBuilder = {
  collect: collectImportNeighbourhood,
  cards: () => [],
};

// --- co-change ---------------------------------------------------------------------

function collectCochange(ctx, scope) {
  const isFocus = scope.kind === 'file' ? (p) => p === scope.path : (p) => moduleOf(p) === scope.path;
  const rows =
    scope.kind === 'file'
      ? ctx.db
          .prepare(
            `SELECT path_a, path_b, co_commits, support, confidence, has_import_edge FROM metric_cochange
              WHERE commit_sha = ? AND (path_a = ? OR path_b = ?)`,
          )
          .all(ctx.commitSha, scope.path, scope.path)
      : ctx.db
          .prepare('SELECT path_a, path_b, co_commits, support, confidence, has_import_edge FROM metric_cochange WHERE commit_sha = ?')
          .all(ctx.commitSha);
  const strength = new Map();
  const edges = [];
  for (const r of rows) {
    if (!(isFocus(r.path_a) || isFocus(r.path_b))) continue;
    if (!ctx.isIncluded(r.path_a) || !ctx.isIncluded(r.path_b)) continue;
    for (const p of [r.path_a, r.path_b]) strength.set(p, Math.max(strength.get(p) ?? 0, r.confidence));
    edges.push({
      id: `cochange:file:${r.path_a}->file:${r.path_b}`,
      from: `file:${r.path_a}`,
      to: `file:${r.path_b}`,
      kind: 'cochange',
      weight: r.confidence,
      attrs: { coCommits: r.co_commits, support: r.support, confidence: r.confidence, noImport: r.has_import_edge === 0 },
    });
  }
  if (scope.kind === 'file' && ctx.isIncluded(scope.path) && !strength.has(scope.path)) strength.set(scope.path, 0);
  const elements = [...strength.entries()]
    .map(([p, s]) => fileNode(p, { isFocus: isFocus(p) }, (isFocus(p) ? 10 : 0) + s))
    .sort((a, b) => compareStrings(a.id, b.id));
  return {
    title: `Changes together with ${scope.path}`,
    source: scope.path,
    elements,
    edges,
    notes: [],
    counts: { files: elements.length, edges: edges.length },
  };
}

export const cochangeBuilder = {
  collect: collectCochange,
  cards: () => [],
};
