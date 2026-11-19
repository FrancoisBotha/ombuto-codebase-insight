// Infrastructure edges of a commit (CDIAG-006, FR-111): resolves the commit's
// raw_infra_link rows (src/worker/parse/infra.js) to raw_infra_node rows. The
// Transform stage writes the result to metric_infra_edge.
//
// Rules:
//   - compose (links of a compose service): depends_on → a compose service,
//     volume → a top-level volume (bind mounts make no edge), network → a
//     top-level network, all by name. The same file is searched first, then
//     the other compose files in the same folder (docker-compose.yml plus its
//     docker-compose.override.yml form one project).
//   - Kubernetes: a Service selector → every Deployment / StatefulSet whose
//     pod template labels hold all the selector's pairs; an Ingress backend →
//     the Service of that name; a config reference → the ConfigMap or Secret
//     of that name. Always within the namespace, where a node without a
//     written namespace matches any namespace (kubectl -n / kustomize decide
//     it at deploy time). Kubernetes names resolve across the commit's files.
//   - A link that resolves to nothing is one unresolved edge (to_node_id
//     NULL), counted in stats.unresolved. A link that resolves to several
//     nodes (a selector matching two workloads) is one edge per node.
//   - Order: from path, link line, link id, then target path and line. edge_id
//     is 1-based in that order, so a re-run writes identical rows.

const comparePath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const dirOf = (p) => {
  const i = String(p).lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
};
const nsMatch = (a, b) => a === null || a === undefined || b === null || b === undefined || a === b;
const WORKLOADS = new Set(['deployment', 'statefulset']);

/**
 * @typedef {{id: number, kind: string, target: string, line: number, detail: object}} LinkRow
 * @typedef {{id: number, path: string, format: string, kind: string, name: string|null, namespace: string|null,
 *            line: number, detail: object, links: LinkRow[]}} NodeRow
 */

/**
 * Resolves infrastructure links. Pure; never throws on odd input.
 *
 * @param {NodeRow[]} nodes  the commit's nodes, including 'unparsed' rows (counted only)
 * @returns {{edges: Array<{edgeId: number, kind: string, fromNodeId: number, toNodeId: number|null, target: string,
 *            isResolved: boolean, fromPath: string, toPath: string|null, line: number, linkId: number}>,
 *            stats: {files: number, unparsed: number, nodes: number, links: number, edges: number, unresolved: number}}}
 */
export function resolveInfraEdges(nodes) {
  const all = nodes ?? [];
  const real = all.filter((n) => n.kind !== 'unparsed');
  const byNode = (a, b) => comparePath(a.path, b.path) || a.line - b.line || a.id - b.id;

  /** format/kind → nodes, sorted. */
  const index = new Map();
  for (const n of real) {
    const key = `${n.format}/${n.kind}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(n);
  }
  for (const list of index.values()) list.sort(byNode);
  const of = (format, kind) => index.get(`${format}/${kind}`) ?? [];

  const composeTargets = (from, kind, name) => {
    const named = of('compose', kind).filter((n) => n.name === name);
    const sameFile = named.filter((n) => n.path === from.path);
    if (sameFile.length > 0) return sameFile.slice(0, 1);
    const sameDir = named.filter((n) => dirOf(n.path) === dirOf(from.path));
    return sameDir.slice(0, 1);
  };

  const k8sByName = (from, kind, name) =>
    of('kubernetes', kind).filter((n) => n.name === name && nsMatch(n.namespace, from.namespace));

  const selectTargets = (from, selector) => {
    const pairs = Object.entries(selector ?? {});
    if (pairs.length === 0) return [];
    const out = [];
    for (const kind of WORKLOADS) {
      for (const w of of('kubernetes', kind)) {
        const labels = w.detail?.labels ?? {};
        if (nsMatch(w.namespace, from.namespace) && pairs.every(([k, v]) => labels[k] === v)) out.push(w);
      }
    }
    return out.sort(byNode);
  };

  /** Target nodes for a link, or null when the link makes no edge at all (bind mounts). */
  const targetsOf = (from, link) => {
    if (from.format === 'compose') {
      if (link.kind === 'depends_on') return composeTargets(from, 'service', link.target);
      if (link.kind === 'network') return composeTargets(from, 'network', link.target);
      if (link.kind === 'volume') return link.detail?.type === 'bind' ? null : composeTargets(from, 'volume', link.target);
      return null;
    }
    if (link.kind === 'selector') return selectTargets(from, link.detail?.selector);
    if (link.kind === 'backend') return k8sByName(from, 'service', link.target);
    if (link.kind === 'config') {
      const kind = link.detail?.kind === 'secret' ? 'secret' : 'configmap';
      return k8sByName(from, kind, link.target);
    }
    return null;
  };

  const work = [];
  let linkCount = 0;
  for (const n of real) {
    for (const l of n.links ?? []) {
      linkCount++;
      work.push({ from: n, link: l });
    }
  }
  work.sort((a, b) => comparePath(a.from.path, b.from.path) || a.link.line - b.link.line || a.link.id - b.link.id);

  const edges = [];
  let unresolved = 0;
  for (const { from, link } of work) {
    let targets;
    try {
      targets = targetsOf(from, link);
    } catch {
      targets = [];
    }
    if (targets === null) continue;
    const base = { kind: link.kind, fromNodeId: from.id, target: link.target, fromPath: from.path, line: link.line, linkId: link.id };
    if (targets.length === 0) {
      unresolved++;
      edges.push({ edgeId: edges.length + 1, ...base, toNodeId: null, isResolved: false, toPath: null });
      continue;
    }
    for (const t of targets) {
      edges.push({ edgeId: edges.length + 1, ...base, toNodeId: t.id, isResolved: true, toPath: t.path });
    }
  }

  return {
    edges,
    stats: {
      files: new Set(all.map((n) => n.path)).size,
      unparsed: all.length - real.length,
      nodes: real.length,
      links: linkCount,
      edges: edges.length,
      unresolved,
    },
  };
}

function parseJson(text, fallback) {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Loads the commit's raw_infra_node / raw_infra_link rows (a blob at several
 * paths counts once, at its first path) and resolves them.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, isExcludedPath?: (path: string) => boolean}} opts
 */
export function loadInfraEdges(db, { commitSha, isExcludedPath = () => false }) {
  const rows = db
    .prepare(
      `SELECT t.path, n.id, n.format, n.kind, n.name, n.namespace, n.line, n.detail
       FROM raw_tree_entry t
       JOIN raw_infra_node n ON n.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, n.ordinal`,
    )
    .all(commitSha);
  const nodes = new Map();
  for (const r of rows) {
    if (nodes.has(r.id) || isExcludedPath(r.path)) continue;
    nodes.set(r.id, {
      id: r.id,
      path: r.path,
      format: r.format,
      kind: r.kind,
      name: r.name,
      namespace: r.namespace,
      line: r.line,
      detail: parseJson(r.detail, {}),
      links: [],
    });
  }
  if (nodes.size > 0) {
    const links = db
      .prepare(
        `SELECT l.id, l.node_id, l.kind, l.target, l.line, l.detail
         FROM raw_infra_link l
         WHERE l.node_id IN (
           SELECT n.id FROM raw_infra_node n JOIN raw_tree_entry t ON t.blob_sha = n.blob_sha WHERE t.commit_sha = ?)
         ORDER BY l.id`,
      )
      .all(commitSha);
    for (const l of links) {
      nodes.get(l.node_id)?.links.push({ id: l.id, kind: l.kind, target: l.target, line: l.line, detail: parseJson(l.detail, {}) });
    }
  }
  return resolveInfraEdges([...nodes.values()]);
}
