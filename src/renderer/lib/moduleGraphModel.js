// Architecture Module Graph view model (epic 6 FR-037). Pure: no DOM, no IPC.
// Input is the architecture:module-graph IPC result (see
// src/main/queries/moduleQueries.js getModuleGraph): folder-level modules with
// stats and cycle ids, module edges with in_cycle, cycles and the
// unresolved-import share.
//
// - Folder clusters: a module's cluster is its parent folder ('src/billing' →
//   'src'); top-level modules ('lib', '.') are unclustered.
// - Layer: derived from conventional folder names (routes → api, services →
//   domain, db → infra, utils → shared, components → ui …); "—" otherwise.
// - buildElkGraph: the ELK JSON graph for the layout worker. With clustering
//   on, clusters are compound nodes holding their modules and intra-cluster
//   edges, and edges between clusters are aggregated between the compound
//   nodes (laid out with SEPARATE_CHILDREN; far faster than routing every
//   cross-hierarchy edge, and the view draws real module edges itself).
// - readLayout: absolute node centres and cluster frames from the ELK result.

// - testOnlyEdgeFiles: the test files behind a test-only edge (epic 48 FR-237).

import { fileRole } from '../../shared/files/fileRoles.js';

/** Id prefix for cluster compound nodes in the ELK graph. */
export const CLUSTER_PREFIX = 'cluster:';
export const DASH = '—';

const NODE_H = 40;
const NODE_MIN_W = 120;

/** Conventional folder names → layer (checked from the innermost folder out). */
const LAYER_BY_FOLDER = (() => {
  const groups = {
    api: ['api', 'apis', 'routes', 'router', 'routers', 'controllers', 'controller', 'handlers', 'endpoints', 'http', 'rest', 'graphql', 'middleware', 'middlewares'],
    ui: ['ui', 'components', 'views', 'pages', 'screens', 'renderer', 'frontend', 'widgets'],
    domain: ['domain', 'core', 'services', 'service', 'models', 'model', 'entities', 'usecases', 'business'],
    infra: ['infra', 'infrastructure', 'db', 'database', 'persistence', 'repositories', 'repository', 'adapters', 'storage', 'queue', 'cache'],
    shared: ['shared', 'common', 'utils', 'util', 'helpers', 'helper'],
  };
  const map = new Map();
  for (const [layer, names] of Object.entries(groups)) for (const n of names) map.set(n, layer);
  return map;
})();

const segments = (modulePath) => (modulePath === '.' ? [] : String(modulePath).split('/').filter(Boolean));

/** The folder cluster of a module (its parent folder), or null for a top-level module. */
export function clusterOf(modulePath) {
  const s = segments(modulePath);
  return s.length < 2 ? null : s.slice(0, -1).join('/');
}

/** The short label of a module: its last folder; '(root)' for root files. */
export function moduleLabel(modulePath) {
  const s = segments(modulePath);
  return s.length === 0 ? '(root)' : s[s.length - 1];
}

/** The module's layer from folder conventions, or "—" when none applies. */
export function layerOf(modulePath) {
  const s = segments(modulePath);
  for (let i = s.length - 1; i >= 0; i--) {
    const layer = LAYER_BY_FOLDER.get(s[i].toLowerCase());
    if (layer) return layer;
  }
  return DASH;
}

/** "4 modules · 5 import edges · 1 cycle", plus "· 2 test-only" when test-only edges are shown. */
export function graphSummary(graph) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const edges = graph?.edges ?? [];
  const testOnly = edges.filter((e) => e.testOnly).length;
  return [
    n(graph?.modules?.length ?? 0, 'module', 'modules'),
    n(edges.length - testOnly, 'import edge', 'import edges'),
    n(graph?.cycles?.length ?? 0, 'cycle', 'cycles'),
    ...(testOnly ? [`${testOnly} test-only`] : []),
  ].join(' · ');
}

/** The module selected when the store's node is not in the graph: the most connected one. */
export function defaultModule(graph) {
  let best = null;
  for (const m of graph?.modules ?? []) {
    const deg = (m.fanIn ?? 0) + (m.fanOut ?? 0);
    if (!best || deg > best.deg) best = { path: m.path, deg };
  }
  return best?.path ?? null;
}

/**
 * The modules and edges left after the filter chips.
 * @param {{modules: object[], edges: object[]}} graph
 * @param {{hideShared?: boolean}} opts  hideShared drops shared-layer modules (utils, common, …)
 */
export function visibleGraph(graph, { hideShared = false } = {}) {
  const modules = (graph?.modules ?? []).filter((m) => !(hideShared && layerOf(m.path) === 'shared'));
  const ids = new Set(modules.map((m) => m.path));
  const edges = (graph?.edges ?? []).filter((e) => ids.has(e.from) && ids.has(e.to));
  return { modules, edges };
}

const nodeWidth = (modulePath) => Math.max(NODE_MIN_W, Math.round(moduleLabel(modulePath).length * 7.5 + 34));

const LAYOUT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.spacing.nodeNode': '24',
  'elk.layered.spacing.nodeNodeBetweenLayers': '40',
  'elk.spacing.componentComponent': '32',
};
const CLUSTER_OPTIONS = { ...LAYOUT_OPTIONS, 'elk.padding': '[top=30,left=14,bottom=14,right=14]' };

/**
 * The ELK JSON graph for the layout worker.
 * @param {{modules: object[], edges: object[]}} graph  usually visibleGraph(...)
 * @param {{clusters?: boolean}} opts  clusters: folder clusters as compound nodes
 */
export function buildElkGraph(graph, { clusters = true } = {}) {
  const leaf = (m) => ({ id: m.path, width: nodeWidth(m.path), height: NODE_H });
  const modules = graph?.modules ?? [];
  const edges = graph?.edges ?? [];
  const edge = (from, to, i) => ({ id: `e${i}:${from}>${to}`, sources: [from], targets: [to] });

  if (!clusters) {
    return {
      id: 'root',
      layoutOptions: LAYOUT_OPTIONS,
      children: modules.map(leaf),
      edges: edges.map((e, i) => edge(e.from, e.to, i)),
    };
  }

  const clusterNodes = new Map();
  const children = [];
  const containerOf = new Map();
  for (const m of modules) {
    const c = clusterOf(m.path);
    if (c === null) {
      children.push(leaf(m));
      containerOf.set(m.path, m.path);
      continue;
    }
    let cn = clusterNodes.get(c);
    if (!cn) {
      cn = { id: CLUSTER_PREFIX + c, layoutOptions: CLUSTER_OPTIONS, children: [], edges: [] };
      clusterNodes.set(c, cn);
      children.push(cn);
    }
    cn.children.push(leaf(m));
    containerOf.set(m.path, cn.id);
  }

  const rootEdges = [];
  const seen = new Set();
  edges.forEach((e, i) => {
    const a = containerOf.get(e.from);
    const b = containerOf.get(e.to);
    if (a === undefined || b === undefined) return;
    if (a === b && a.startsWith(CLUSTER_PREFIX)) {
      clusterNodes.get(a.slice(CLUSTER_PREFIX.length)).edges.push(edge(e.from, e.to, i));
      return;
    }
    if (a === b) return;
    const key = a + '>' + b;
    if (seen.has(key)) return;
    seen.add(key);
    rootEdges.push(edge(a, b, i));
  });

  return {
    id: 'root',
    layoutOptions: { ...LAYOUT_OPTIONS, 'elk.hierarchyHandling': 'SEPARATE_CHILDREN' },
    children,
    edges: rootEdges,
  };
}

/**
 * Absolute positions from a laid-out ELK graph.
 * @returns {{width: number, height: number,
 *            nodes: Record<string, {x: number, y: number, w: number, h: number}>,
 *            clusters: Array<{id: string, label: string, x: number, y: number, w: number, h: number}>}}
 *   node x / y are box centres; cluster x / y the top-left corner.
 */
export function readLayout(result) {
  const nodes = {};
  const clusters = [];
  for (const c of result?.children ?? []) {
    const cx = c.x ?? 0;
    const cy = c.y ?? 0;
    if (String(c.id).startsWith(CLUSTER_PREFIX)) {
      const id = c.id.slice(CLUSTER_PREFIX.length);
      clusters.push({ id, label: id + '/', x: cx, y: cy, w: c.width ?? 0, h: c.height ?? 0 });
      for (const n of c.children ?? []) {
        nodes[n.id] = { x: cx + (n.x ?? 0) + n.width / 2, y: cy + (n.y ?? 0) + n.height / 2, w: n.width, h: n.height };
      }
    } else {
      nodes[c.id] = { x: cx + c.width / 2, y: cy + c.height / 2, w: c.width, h: c.height };
    }
  }
  return { width: result?.width ?? 0, height: result?.height ?? 0, nodes, clusters };
}

/** Zoom limits for the graph canvas. */
export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 1.6;

/** The zoom that fits `bounds` in `viewport` with a small margin, clamped to [ZOOM_MIN, 1]. */
export function fitZoom(bounds, viewport) {
  const w = Math.max(1, bounds?.width ?? 0);
  const h = Math.max(1, bounds?.height ?? 0);
  const z = Math.min(viewport.width / w, viewport.height / h) * 0.95;
  return Math.min(1, Math.max(ZOOM_MIN, +z.toFixed(3)));
}

/** The graph footer's unresolved-import share. */
export function unresolvedShareText(u) {
  if (!u) return 'Unresolved-import share not recorded';
  if (!u.unresolved || !(u.share > 0)) return 'All in-repo imports resolved';
  const pct = u.share * 100;
  const shown = pct < 1 ? '<1' : String(Math.round(pct));
  const counts = u.total ? ` (${u.unresolved.toLocaleString('en-US')} of ${u.total.toLocaleString('en-US')})` : '';
  return `${shown}% of in-repo imports unresolved${counts}`;
}

/**
 * The test files behind a test-only module edge (epic 48 FR-237), from the
 * edge's import pairs (architecture:module importPairs): each distinct file of
 * role 'test' (fileRole) at either end of a pair, with the imports it takes
 * part in; most imports first, then by path. A pair with no test end (the
 * classifier saw more than the path alone) falls back to its from file.
 * @param {Array<{from: string, to: string, importCount?: number}>|null} pairs
 * @returns {Array<{path: string, importCount: number}>}
 */
export function testOnlyEdgeFiles(pairs) {
  const counts = new Map();
  const isTest = (p) => fileRole({ path: p }) === 'test';
  for (const pair of pairs ?? []) {
    const n = pair.importCount ?? 1;
    const ends = [pair.from, pair.to].filter(isTest);
    for (const p of ends.length ? ends : [pair.from]) counts.set(p, (counts.get(p) ?? 0) + n);
  }
  return [...counts]
    .map(([path, importCount]) => ({ path, importCount }))
    .sort((a, b) => b.importCount - a.importCount || a.path.localeCompare(b.path));
}

const num = (v) => (v === null || v === undefined ? DASH : Number(v).toLocaleString('en-US'));
const byCountThenPath = (a, b) => b.importCount - a.importCount || a.path.localeCompare(b.path);

/**
 * The inspector for one module: stats, cycle membership, Imports / Imported By.
 * Null when the module is not in the graph.
 */
export function inspectorModel(graph, modulePath) {
  const m = (graph?.modules ?? []).find((x) => x.path === modulePath);
  if (!m) return null;
  const cycleOf = new Map((graph.modules ?? []).map((x) => [x.path, x.cycleId ?? null]));
  const inCycle = m.cycleId !== null && m.cycleId !== undefined;
  const near = (other, e) => ({
    path: other, importCount: e.importCount ?? 1, inCycle: !e.testOnly && !!e.inCycle, testOnly: !!e.testOnly,
    otherInCycle: cycleOf.get(other) !== null && cycleOf.get(other) !== undefined,
  });
  const edges = graph.edges ?? [];
  return {
    path: m.path,
    label: moduleLabel(m.path),
    inCycle,
    cycleWith: inCycle ? graph.modules.filter((x) => x.cycleId === m.cycleId && x.path !== m.path).map((x) => x.path).sort() : [],
    stats: [
      ['Files', num(m.fileCount)],
      ['LOC', num(m.loc)],
      ['Fan-in', num(m.fanIn)],
      ['Fan-out', num(m.fanOut)],
      ['Instability', m.instability === null || m.instability === undefined ? DASH : Number(m.instability).toFixed(2)],
      ['Bus factor', m.busFactor ? num(m.busFactor) : DASH],
      ['Layer', layerOf(m.path)],
    ].map(([k, v]) => ({ k, v })),
    imports: edges.filter((e) => e.from === m.path).map((e) => near(e.to, e)).sort(byCountThenPath),
    importedBy: edges.filter((e) => e.to === m.path).map((e) => near(e.from, e)).sort(byCountThenPath),
  };
}
