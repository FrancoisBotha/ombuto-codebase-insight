// The computed diagram model (epic 17 FR-112, FR-116, FR-118; CDIAG-007).
// One shape for every computed diagram type, built in the main process by
// src/main/diagrams/ from raw_* and metric_* rows and read by the renderers,
// the Mermaid / PlantUML generators and the exports. Plain data: no
// functions, no Maps, safe to send over IPC. Pure module, no I/O.
//
// ---------------------------------------------------------------------------
// Diagram
// ---------------------------------------------------------------------------
//   {
//     type        one of DIAGRAM_TYPES
//     kind        'box' | 'graph' | 'git' (DIAGRAM_KIND[type]): which renderer
//     commitSha   the analysed commit it was built from
//     title       e.g. 'Database schema', 'Classes in src/models'
//     scope       { kind, path, ...} — see Scope below
//     source      where it came from, for the header: '3 .sql files',
//                 'src/models', 'package-lock.json', the branch name
//     available   false until the stage the type reads from has finished
//     reason      why it is unavailable (null when available)
//     boxes       Box[]    box diagrams (erd, class, infra); [] otherwise
//     nodes       Node[]   graph diagrams; [] otherwise
//     edges       Edge[]   every kind
//     commits     Commit[] git graph; [] otherwise
//     completeness Completeness
//   }
//
// Box (a table, a type, an infrastructure object):
//   { id, label, kind, stereotype, source, size, rows: Row[] }
//     kind        table | class | interface | struct | enum | type |
//                 service | volume | network | deployment | statefulset |
//                 ingress | configmap | secret | module (module API)
//     stereotype  text shown above the label ('interface', 'volume'), or null
//     size        what "largest" means for the box limit (columns, members,
//                 rows plus links)
// Row (a column, a member, an image / port / env name):
//   { id, label, kind, type, visibility, flags, source }
//     kind        column | field | property | method | image | port | env |
//                 container | key; module API rows (STAPI-006): the symbol
//                 kind (function | class | variable | ...) or 'uses'
//     type        declared type text, or null
//     visibility  public | protected | private | package, or null
//     flags       subset of ROW_FLAGS in that order ('pk', 'fk', 'unique',
//                 'not_null')
//
// Node (a module, a file, a package, a lockfile root, a group):
//   { id, label, kind, source, ref, size, attrs }
//     ref         what clicking opens: { kind: 'module'|'file'|'package', path,
//                 ...} or null
//     attrs       per-type facts (loc, inCycle, hop, isDirect, isDev, ...)
//
// Edge:
//   { id, from, to, kind, label, fromRow, toRow, weight, source, attrs }
//     from / to   box, node or commit ids
//     fromRow / toRow  row ids for row-to-row connectors (ERD), or null
//     weight      import count, co-change confidence, or null
//     kind        foreign_key | extends | implements | association |
//                 depends_on | volume | network | selector | backend | config |
//                 imports | cochange | direct | transitive | parent | merge
//                 | calls | external (call graph, CALLG-007) | initial |
//                 transition (state machine, STAPI-004)
//                 | contains (route surface prefix -> route, STAPI-008)
//
// Commit (git graph), newest first:
//   { id, sha, shortSha, parents, subject, authorName, committedAt, isMerge, refs }
//     parents     parent shas that are inside the shown range
//     refs        branch names pointing at the commit (the analysed branch)
//
// Source location: every box, row, node and edge that comes from a line of
// the repo carries source = { path, line } (line null for a whole file) so
// the renderer can open Files there; null when there is no file (a module).
//
// Completeness:
//   { shown, total, limit, truncated, edgesShown, edgesTotal, notes }
//     shown / total   boxes, nodes or commits shown and in scope
//     limit           the box / node / commit limit applied
//     notes           [{ key, count, label }] for the canvas footer, e.g.
//                     '2 statements not parsed', 'showing 40 of 112'
//
// Scope: { kind, path } where kind is one of SCOPE_KINDS. 'repo' has path
// null; 'folder' path '' is the repo root; the git graph takes
// { kind: 'range', path: null, from, to } (commits reachable from `to`,
// default the analysed commit, and not from `from`).
//
// Determinism (FR-116): for the same commit and options the model is
// identical. Boxes, nodes and commits come in each builder's documented
// order, rows in declaration order, edges by (from, to, kind, id). Over the
// limit, applyLimit keeps the largest elements (size descending, then id)
// and leaves them in their original order.

/** Computed diagram types, in gallery order. */
export const DIAGRAM_TYPES = Object.freeze([
  'erd',
  'class',
  'infra',
  'module_graph',
  'import_neighbourhood',
  'cochange',
  'package_tree',
  'git_graph',
]);

/**
 * Which renderer draws each type. Also has call_graph (CALLG-007): an Epic 19
 * graph model built by src/main/diagrams/builders/callGraph.js, listed under
 * diagrams:list callGroups rather than in DIAGRAM_TYPES (callDiagramModel.js);
 * test_map (STAPI-005): an Epic 20 graph model built by
 * src/main/diagrams/builders/testMap.js, listed under diagrams:list
 * testGroups (testMapModel.js); module_api (STAPI-006): an Epic 20 box
 * model built by src/main/diagrams/builders/moduleApi.js, listed under
 * diagrams:list apiGroups (moduleApiModel.js); state_machine (STAPI-004): an
 * Epic 20 graph model built by src/main/diagrams/builders/stateMachine.js,
 * listed under diagrams:list stateGroups (stateMachineModel.js); and
 * route_surface (STAPI-008): an Epic 20 graph model (a route tree) built by
 * src/main/diagrams/builders/routeSurface.js, listed under diagrams:list
 * surfaceGroups (routeSurfaceModel.js).
 */
export const DIAGRAM_KIND = Object.freeze({
  erd: 'box',
  class: 'box',
  infra: 'box',
  module_graph: 'graph',
  import_neighbourhood: 'graph',
  cochange: 'graph',
  package_tree: 'graph',
  git_graph: 'git',
  call_graph: 'graph',
  test_map: 'graph',
  module_api: 'box',
  state_machine: 'graph',
  route_surface: 'graph',
});

/** Gallery labels per type. */
export const DIAGRAM_LABELS = Object.freeze({
  erd: 'Database schema (ERD)',
  class: 'Class diagram',
  infra: 'Infrastructure',
  module_graph: 'Module graph',
  import_neighbourhood: 'Import neighbourhood',
  cochange: 'Co-change graph',
  package_tree: 'Package tree',
  git_graph: 'Git graph',
  call_graph: 'Call graph',
  test_map: 'Test map',
  module_api: 'Module API',
  state_machine: 'State machine',
  route_surface: 'Route surface',
});

export const SCOPE_KINDS = Object.freeze(['repo', 'module', 'folder', 'file', 'lockfile', 'range']);

/** Scope kinds each type accepts; the first is the default when no scope is given (null = a scope is required). */
export const TYPE_SCOPES = Object.freeze({
  erd: Object.freeze(['repo', 'folder']),
  class: Object.freeze(['module', 'folder', 'file']),
  infra: Object.freeze(['repo', 'folder']),
  module_graph: Object.freeze(['repo']),
  import_neighbourhood: Object.freeze(['file']),
  cochange: Object.freeze(['file', 'module']),
  package_tree: Object.freeze(['lockfile']),
  git_graph: Object.freeze(['range']),
  test_map: Object.freeze(['repo', 'module', 'folder']), // STAPI-005, testMapModel.js TEST_MAP_SCOPES
});

/** Types whose scope must be given (no repo-wide default). */
export const SCOPE_REQUIRED = Object.freeze(new Set(['class', 'import_neighbourhood', 'cochange', 'package_tree']));

/** Row flags, in display order. */
export const ROW_FLAGS = Object.freeze(['pk', 'fk', 'unique', 'not_null']);

/** Box limit for box diagrams (NFR-031: 150 boxes lay out within 2 s). */
export const DEFAULT_BOX_LIMIT = 150;
/** Node limit for graph diagrams (NFR-031: 300 graph nodes). */
export const DEFAULT_NODE_LIMIT = 300;
/** Largest box / node limit a caller may ask for. */
export const MAX_ELEMENT_LIMIT = 1000;

/** Commits the git graph shows when no count is given. */
export const DEFAULT_GIT_COMMITS = 200;
/**
 * The git graph's documented cap (FR-115): never more than this many commits,
 * whatever the caller asks for. Lane layout and SVG stay readable and fast at
 * this size; narrow the range to see older history.
 */
export const GIT_GRAPH_MAX_COMMITS = 500;

/** Import neighbourhood depth: 1 (default) or 2 hops. */
export const MAX_IMPORT_HOPS = 2;

function clampInt(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** The element limit for a type: options.limit clamped to 1..MAX_ELEMENT_LIMIT, else the kind's default. */
export function elementLimit(type, limit) {
  const fallback = DIAGRAM_KIND[type] === 'box' ? DEFAULT_BOX_LIMIT : DEFAULT_NODE_LIMIT;
  return clampInt(limit, fallback, 1, MAX_ELEMENT_LIMIT);
}

/** The git graph commit count: clamped to 1..GIT_GRAPH_MAX_COMMITS, default DEFAULT_GIT_COMMITS. */
export function gitCommitLimit(count) {
  return clampInt(count, DEFAULT_GIT_COMMITS, 1, GIT_GRAPH_MAX_COMMITS);
}

/** Import hops clamped to 1..MAX_IMPORT_HOPS. */
export function importHops(hops) {
  return clampInt(hops, 1, 1, MAX_IMPORT_HOPS);
}

/** '1 statement' / '2 statements'. */
export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** A footer note. */
export function note(key, count, label) {
  return { key, count, label };
}

export const compareStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Edge order: from, to, kind, id. */
export function compareEdges(a, b) {
  return compareStrings(a.from, b.from) || compareStrings(a.to, b.to) || compareStrings(a.kind, b.kind) || compareStrings(a.id, b.id);
}

/** A source location, or null without a path. */
export function sourceAt(path, line = null) {
  return path === null || path === undefined ? null : { path, line: line ?? null };
}

/** An edge with every field present. */
export function makeEdge(e) {
  return {
    id: e.id,
    from: e.from,
    to: e.to,
    kind: e.kind,
    label: e.label ?? null,
    fromRow: e.fromRow ?? null,
    toRow: e.toRow ?? null,
    weight: e.weight ?? null,
    source: e.source ?? null,
    attrs: e.attrs ?? {},
  };
}

/**
 * The largest `limit` elements (size descending, then id), in their original
 * order. Returns { kept, total, truncated }.
 *
 * @template {{id: string, size: number}} T
 * @param {T[]} elements
 * @param {number} limit
 */
export function applyLimit(elements, limit) {
  if (elements.length <= limit) return { kept: elements, total: elements.length, truncated: false };
  const keep = new Set(
    [...elements]
      .sort((a, b) => b.size - a.size || compareStrings(a.id, b.id))
      .slice(0, limit)
      .map((e) => e.id),
  );
  return { kept: elements.filter((e) => keep.has(e.id)), total: elements.length, truncated: true };
}

/**
 * Finishes a box or graph diagram: applies the element limit, keeps only the
 * edges whose ends are both shown, orders edges and fills completeness.
 *
 * @param {object} base  type, commitSha, title, scope, source
 * @param {{elements: Array<{id: string, size: number}>, edges: object[], limit: number, notes?: object[]}} parts
 */
export function finishDiagram(base, { elements, edges, limit, notes = [] }) {
  const { kept, total, truncated } = applyLimit(elements, limit);
  const ids = new Set(kept.map((e) => e.id));
  const shownEdges = edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map(makeEdge).sort(compareEdges);
  const allNotes = truncated ? [...notes, note('truncated', kept.length, `showing ${kept.length} of ${total}`)] : notes;
  const kind = DIAGRAM_KIND[base.type];
  return {
    ...emptyDiagram(base.type, base.commitSha, base.scope),
    title: base.title,
    source: base.source,
    boxes: kind === 'box' ? kept : [],
    nodes: kind === 'graph' ? kept : [],
    edges: shownEdges,
    completeness: {
      shown: kept.length,
      total,
      limit,
      truncated,
      edgesShown: shownEdges.length,
      edgesTotal: edges.length,
      notes: allNotes.filter((n) => n.count > 0),
    },
  };
}

/**
 * An empty, available diagram of `type`; with `reason`, an unavailable one.
 *
 * @param {string} type
 * @param {string|null} commitSha
 * @param {object|null} scope
 * @param {string|null} [reason]
 */
export function emptyDiagram(type, commitSha, scope, reason = null) {
  return {
    type,
    kind: DIAGRAM_KIND[type],
    commitSha,
    title: DIAGRAM_LABELS[type],
    scope: scope ?? null,
    source: null,
    available: reason === null,
    reason,
    boxes: [],
    nodes: [],
    edges: [],
    commits: [],
    completeness: { shown: 0, total: 0, limit: 0, truncated: false, edgesShown: 0, edgesTotal: 0, notes: [] },
  };
}
