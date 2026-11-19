// Infrastructure builder (CDIAG-007, FR-112): docker-compose and Kubernetes
// objects (raw_infra_node, written by Extract files, src/worker/parse/infra.js)
// and the resolved links between them (metric_infra_edge, written by
// Transform, src/worker/transform/infraEdges.js).
//
//   box   one per object, id 'infra:<path>#<ordinal>', in path then file
//         order; kind is the node kind (service, volume, deployment, ...),
//         also the stereotype; size is the row count. A blob at two paths is
//         drawn once, at its first path (as infraEdges does).
//   row   image, then ports, then container images, environment variable
//         names and ConfigMap / Secret key names. Names only: values are
//         never read or stored (FR-111).
//   edge  one per resolved metric_infra_edge between two shown objects, id
//         'edge:<edge_id>', kind the link kind, source the link's line.
//   notes files_unparsed (candidate files that failed to parse) and
//         links_unresolved (links from shown objects that resolve to nothing).
// Scope: the repo, or a folder. Generated or vendored files are left out.
import { inFolder } from '../diagramContext.js';
import { note, plural, sourceAt } from '../../../shared/diagrams/diagramModel.js';

function parseJson(text, fallback) {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
}

const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

function rowsFor(boxId, n, source) {
  const detail = parseJson(n.detail, {});
  const rows = [];
  const add = (kind, label, type = null) => rows.push({ id: `${boxId}.${kind}.${rows.length}`, label, kind, type, visibility: null, flags: [], source });
  const containers = Array.isArray(detail.containers) ? detail.containers.filter((c) => c && typeof c === 'object') : [];
  if (n.image && containers.length <= 1) add('image', n.image);
  for (const p of strings(parseJson(n.ports, []))) add('port', p);
  if (containers.length > 1) {
    for (const c of containers) add('container', String(c.name ?? ''), typeof c.image === 'string' ? c.image : null);
  }
  for (const e of strings(detail.env)) add('env', e);
  for (const k of strings(detail.keys)) add('key', k);
  return rows;
}

function collect(ctx, scope) {
  const folder = scope.kind === 'folder' ? scope.path : '';
  const shown = (path) => ctx.isIncluded(path) && !ctx.isGenerated(path) && inFolder(path, folder);
  const rows = ctx.db
    .prepare(
      `SELECT t.path, n.id, n.ordinal, n.kind, n.name, n.namespace, n.image, n.ports, n.line, n.detail
         FROM raw_tree_entry t JOIN raw_infra_node n ON n.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?
        ORDER BY t.path, n.ordinal`,
    )
    .all(ctx.commitSha);

  const byNode = new Map();
  const boxes = [];
  const unparsedFiles = new Set();
  for (const n of rows) {
    if (!shown(n.path)) continue;
    if (n.kind === 'unparsed') {
      unparsedFiles.add(n.path);
      continue;
    }
    if (byNode.has(n.id)) continue;
    const id = `infra:${n.path}#${n.ordinal}`;
    const source = sourceAt(n.path, n.line);
    const box = { id, label: n.name ?? '', kind: n.kind, stereotype: n.kind, source, size: 0, rows: rowsFor(id, n, source) };
    box.size = box.rows.length;
    byNode.set(n.id, box);
    boxes.push(box);
  }

  const edges = [];
  let unresolved = 0;
  const infraEdges = ctx.db
    .prepare('SELECT edge_id, kind, from_node_id, to_node_id, target, is_resolved, from_path, line FROM metric_infra_edge WHERE commit_sha = ? ORDER BY edge_id')
    .all(ctx.commitSha);
  for (const e of infraEdges) {
    const from = byNode.get(e.from_node_id);
    if (!from) continue;
    const to = e.is_resolved ? byNode.get(e.to_node_id) : undefined;
    if (!e.is_resolved) {
      unresolved += 1;
      continue;
    }
    if (!to) continue;
    edges.push({ id: `edge:${e.edge_id}`, from: from.id, to: to.id, kind: e.kind, label: e.target, source: sourceAt(e.from_path, e.line) });
  }

  const files = [...new Set(boxes.map((b) => b.source.path))];
  const source = files.length <= 3 ? files.join(', ') : `${files.slice(0, 3).join(', ')} +${files.length - 3} more`;
  return {
    title: 'Infrastructure',
    source,
    elements: boxes,
    edges,
    notes: [
      note('files_unparsed', unparsedFiles.size, `${plural(unparsedFiles.size, 'file')} not parsed`),
      note('links_unresolved', unresolved, `${plural(unresolved, 'link')} unresolved`),
    ],
    counts: { nodes: boxes.length, edges: edges.length, files: files.length },
  };
}

export const infraBuilder = {
  collect,
  /** One infrastructure card when compose or Kubernetes objects exist. */
  cards(ctx) {
    const scope = { kind: 'repo', path: null };
    const c = collect(ctx, scope);
    if (c.elements.length === 0) return [];
    return [{ type: 'infra', scope, title: c.title, source: c.source, counts: c.counts }];
  },
};
