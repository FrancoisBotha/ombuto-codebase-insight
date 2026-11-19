// Infrastructure extraction from YAML (CDIAG-006, FR-111): docker-compose
// files and Kubernetes manifests, parsed with the vendored tree-sitter-yaml
// grammar. Extract files (src/worker/stages/extractFiles.js) writes the result
// to raw_infra_node / raw_infra_link; Transform resolves the links
// (src/worker/transform/infraEdges.js).
//
// Which files:
//   - compose: a YAML path whose file name is docker-compose*.yml / .yaml or
//     compose*.yml / .yaml. Reads `services` (image, build, ports, volumes,
//     depends_on, networks, environment variable names) and the top-level
//     `volumes` and `networks`.
//   - kubernetes: any other YAML path whose text has `apiVersion:` and
//     `kind:` at the start of a line. Every document of the file is read; a
//     document whose kind is Deployment, StatefulSet, Service, Ingress,
//     ConfigMap or Secret and that has metadata.name becomes a node. Other
//     kinds (and YAML that is neither) are ignored.
// Nothing else is read, so CI workflows, OpenAPI files and the like produce
// no rows. raw_blob.language / parse_status are not affected: YAML has no
// symbol extractor, so Size & Inventory and code metrics stay unchanged.
//
// A candidate file that fails to parse (a Helm template, whose `{{ }}` is not
// YAML) or whose grammar is unavailable is skipped as a whole and reported
// as `unparsed` with the line of the first error. Helm, Kustomize and
// Terraform are out of scope (epic 17 §3).
//
// Values are never stored (NFR / FR-111): of `environment` (compose), `env`
// (containers), ConfigMap `data` / `binaryData` and Secret `data` /
// `stringData` only the names (keys) are taken. Their value nodes are never
// turned into text, except that a compose list item `NAME=value` is cut at
// `=` straight away and only NAME is kept. A container env entry's
// `valueFrom` reference (the ConfigMap or Secret *name*) becomes a config link.
//
// Link kinds (raw_infra_link.kind): depends_on, volume (detail.type volume |
// bind, detail.mount), network, selector (Service; target is `k=v` pairs
// sorted by key, detail.selector the map), backend (Ingress; target the
// Service name, detail host / path / port), config (workload to ConfigMap or
// Secret; detail.kind configmap | secret). Lines are 1-based: a compose node's
// line is its name key, a Kubernetes node's its `kind` key, a link's the
// value it names.

/** Grammar id (resources/grammars/grammars.json) used for infrastructure files. */
export const INFRA_GRAMMAR = 'yaml';

const YAML_PATH = /\.ya?ml$/i;
const COMPOSE_NAME = /^(docker-compose|compose)([.\-_][^/]*)?\.ya?ml$/i;
const HAS_API_VERSION = /^apiVersion\s*:/m;
const HAS_KIND = /^kind\s*:/m;

const K8S_KINDS = Object.freeze({
  Deployment: 'deployment',
  StatefulSet: 'statefulset',
  Service: 'service',
  Ingress: 'ingress',
  ConfigMap: 'configmap',
  Secret: 'secret',
});

const WRAPPERS = new Set(['block_node', 'flow_node']);
const DECORATIONS = new Set(['anchor', 'tag', 'comment']);

const baseName = (p) => String(p).split('/').pop();

/**
 * Which infrastructure format a blob is a candidate for, from its paths and
 * text: 'compose', 'kubernetes' or null.
 *
 * @param {string[]} paths
 * @param {string|null} text
 * @returns {'compose'|'kubernetes'|null}
 */
export function infraFormatOf(paths, text) {
  const yamlPaths = (paths ?? []).filter((p) => YAML_PATH.test(p));
  if (yamlPaths.length === 0 || typeof text !== 'string') return null;
  if (yamlPaths.some((p) => COMPOSE_NAME.test(baseName(p)))) return 'compose';
  if (HAS_API_VERSION.test(text) && HAS_KIND.test(text)) return 'kubernetes';
  return null;
}

// --- YAML tree helpers ----------------------------------------------------------

const lineOf = (node) => node.startPosition.row + 1;

/** The content node of a block_node / flow_node (skipping anchor, tag, comment), or the node itself. */
function inner(node) {
  if (!node) return null;
  if (!WRAPPERS.has(node.type)) return node;
  for (const c of node.namedChildren) if (c && !DECORATIONS.has(c.type)) return c;
  return null;
}

function unquoteDouble(s) {
  return s.replace(/\\(["\\/bfnrt])/g, (_, c) => ({ b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' })[c] ?? c);
}

/** The text of a scalar node (plain or quoted), or null for anything else. */
function scalar(node) {
  const n = inner(node);
  if (!n) return null;
  switch (n.type) {
    case 'plain_scalar':
      return n.text.trim();
    case 'double_quote_scalar':
      return unquoteDouble(n.text.slice(1, -1));
    case 'single_quote_scalar':
      return n.text.slice(1, -1).replace(/''/g, "'");
    default:
      return null;
  }
}

/** Pairs of a block or flow mapping, in order: {key, line, value}. Value nodes are not read. */
function pairs(node) {
  const n = inner(node);
  if (!n || (n.type !== 'block_mapping' && n.type !== 'flow_mapping')) return [];
  const out = [];
  for (const c of n.namedChildren) {
    if (!c || (c.type !== 'block_mapping_pair' && c.type !== 'flow_pair')) continue;
    const key = scalar(c.childForFieldName('key'));
    if (key === null || key === '<<') continue;
    out.push({ key, line: lineOf(c), value: c.childForFieldName('value') });
  }
  return out;
}

/** Items of a block or flow sequence, in order: {node, line}. */
function items(node) {
  const n = inner(node);
  if (!n) return [];
  const out = [];
  if (n.type === 'block_sequence') {
    for (const c of n.namedChildren) {
      if (!c || c.type !== 'block_sequence_item') continue;
      const value = c.namedChildren.find((x) => x && WRAPPERS.has(x.type)) ?? null;
      out.push({ node: value, line: lineOf(c) });
    }
  } else if (n.type === 'flow_sequence') {
    for (const c of n.namedChildren) if (c && c.type === 'flow_node') out.push({ node: c, line: lineOf(c) });
  }
  return out;
}

const isMapping = (node) => ['block_mapping', 'flow_mapping'].includes(inner(node)?.type);
const isSequence = (node) => ['block_sequence', 'flow_sequence'].includes(inner(node)?.type);

/** The value node of the first pair named `key`, or null. */
function get(node, key) {
  for (const p of pairs(node)) if (p.key === key) return p.value;
  return null;
}

/** get() through a path of keys. */
function dig(node, ...keys) {
  let n = node;
  for (const k of keys) {
    if (!n) return null;
    n = get(n, k);
  }
  return n;
}

/** Keys of a mapping (names only; values untouched). */
const keysOf = (node) => pairs(node).map((p) => p.key);

/** Entries of a mapping whose values are scalars, as an object (labels, selectors). */
function scalarMap(node) {
  const out = {};
  for (const p of pairs(node)) {
    const v = scalar(p.value);
    if (v !== null) out[p.key] = v;
  }
  return out;
}

function firstErrorNode(root) {
  let node = root;
  while (!(node.isError || node.isMissing)) {
    const next = node.children.find((c) => c && c.hasError);
    if (!next) break;
    node = next;
  }
  return node;
}

/** Without null / undefined / empty-array members, so detail JSON stays small. */
function compact(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  return out;
}

function makeNode(fields) {
  return {
    document: fields.document,
    kind: fields.kind,
    name: fields.name,
    namespace: fields.namespace ?? null,
    image: fields.image ?? null,
    ports: fields.ports && fields.ports.length > 0 ? fields.ports : null,
    line: fields.line,
    detail: compact(fields.detail ?? {}),
    // Stable sort: document order, ties (flow sequences on one line) as written.
    links: [...(fields.links ?? [])].sort((a, b) => a.line - b.line),
  };
}

// --- docker-compose ---------------------------------------------------------------

/** The variable name of a compose `environment` list item, cut at `=` (the value is dropped unread). */
function envNameOfItem(node) {
  const n = inner(node);
  if (!n || !['plain_scalar', 'double_quote_scalar', 'single_quote_scalar'].includes(n.type)) return null;
  const raw = scalar(n);
  const eq = raw.indexOf('=');
  const name = (eq === -1 ? raw : raw.slice(0, eq)).trim();
  return name === '' ? null : name;
}

function envNames(node) {
  if (isMapping(node)) return keysOf(node);
  return items(node)
    .map((it) => envNameOfItem(it.node))
    .filter((n) => n !== null);
}

function composePort(node) {
  const s = scalar(node);
  if (s !== null) return s;
  if (!isMapping(node)) return null;
  const target = scalar(get(node, 'target'));
  if (target === null) return null;
  const published = scalar(get(node, 'published'));
  const protocol = scalar(get(node, 'protocol'));
  return `${published !== null ? `${published}:` : ''}${target}${protocol ? `/${protocol}` : ''}`;
}

const looksLikePath = (s) => /^[.~/\\]/.test(s) || /^[A-Za-z]:[\\/]/.test(s) || /[\\/]/.test(s);

/** A compose volume entry as {source, type, mount}, or null for anonymous / tmpfs volumes. */
function composeVolume(node) {
  const s = scalar(node);
  if (s !== null) {
    // SOURCE:TARGET[:MODE]; a Windows drive letter in SOURCE is not a separator.
    const drive = /^[A-Za-z]:[\\/]/.test(s) ? 2 : 0;
    const sep = s.indexOf(':', drive);
    if (sep === -1) return null; // anonymous volume: container path only
    const source = s.slice(0, sep);
    const rest = s.slice(sep + 1);
    const mount = rest.split(':')[0];
    return { source, type: looksLikePath(source) ? 'bind' : 'volume', mount };
  }
  if (!isMapping(node)) return null;
  const source = scalar(get(node, 'source'));
  const type = scalar(get(node, 'type')) ?? (source !== null && looksLikePath(source) ? 'bind' : 'volume');
  if (source === null || (type !== 'volume' && type !== 'bind')) return null;
  return { source, type, mount: scalar(get(node, 'target')) };
}

/** Names from a sequence of scalars or the keys of a mapping, with lines and the map values. */
function namesOf(node) {
  if (isSequence(node)) {
    return items(node)
      .map((it) => ({ name: scalar(it.node), line: it.line, value: null }))
      .filter((x) => x.name !== null);
  }
  return pairs(node).map((p) => ({ name: p.key, line: p.line, value: p.value }));
}

function composeService(document, name, line, svc) {
  const links = [];
  const detail = {};
  let image = null;
  const ports = [];
  for (const p of pairs(svc)) {
    switch (p.key) {
      case 'image':
        image = scalar(p.value);
        break;
      case 'build':
        detail.build = scalar(p.value) ?? scalar(get(p.value, 'context'));
        break;
      case 'ports':
        for (const it of items(p.value)) {
          const port = composePort(it.node);
          if (port !== null) ports.push(port);
        }
        break;
      case 'volumes':
        for (const it of items(p.value)) {
          const v = composeVolume(it.node);
          if (v) links.push({ kind: 'volume', target: v.source, line: it.line, detail: compact({ type: v.type, mount: v.mount }) });
        }
        break;
      case 'depends_on':
        for (const d of namesOf(p.value)) {
          const condition = d.value ? scalar(get(d.value, 'condition')) : null;
          links.push({ kind: 'depends_on', target: d.name, line: d.line, detail: compact({ condition }) });
        }
        break;
      case 'networks':
        for (const n of namesOf(p.value)) links.push({ kind: 'network', target: n.name, line: n.line, detail: {} });
        break;
      case 'environment':
        detail.env = envNames(p.value);
        break;
      default:
        break;
    }
  }
  return makeNode({ document, kind: 'service', name, line, image, ports, detail, links });
}

function extractCompose(documents) {
  const nodes = [];
  for (const { index, top } of documents) {
    const services = get(top, 'services');
    if (!services && !get(top, 'volumes') && !get(top, 'networks')) continue;
    for (const s of pairs(services)) nodes.push(composeService(index, s.key, s.line, s.value));
    for (const kind of ['volume', 'network']) {
      for (const v of pairs(get(top, `${kind}s`))) nodes.push(makeNode({ document: index, kind, name: v.key, line: v.line }));
    }
  }
  return nodes;
}

// --- Kubernetes -------------------------------------------------------------------

function configLink(kind, nameNode) {
  const name = scalar(nameNode);
  return name === null ? null : { kind: 'config', target: name, line: lineOf(nameNode), detail: { kind } };
}

function workload(document, kind, meta, top) {
  const template = dig(top, 'spec', 'template');
  const podSpec = get(template, 'spec');
  const links = [];
  const env = [];
  const ports = [];
  const containers = [];
  const push = (l) => l && links.push(l);
  for (const { node: c } of items(get(podSpec, 'containers'))) {
    containers.push(compact({ name: scalar(get(c, 'name')), image: scalar(get(c, 'image')) }));
    for (const { node: p } of items(get(c, 'ports'))) {
      const port = scalar(get(p, 'containerPort'));
      if (port !== null) ports.push(port);
    }
    for (const { node: e } of items(get(c, 'env'))) {
      const name = scalar(get(e, 'name'));
      if (name !== null) env.push(name);
      // `value` is never read; a valueFrom reference names a ConfigMap or Secret.
      const from = get(e, 'valueFrom');
      push(configLink('configmap', dig(from, 'configMapKeyRef', 'name')));
      push(configLink('secret', dig(from, 'secretKeyRef', 'name')));
    }
    for (const { node: e } of items(get(c, 'envFrom'))) {
      push(configLink('configmap', dig(e, 'configMapRef', 'name')));
      push(configLink('secret', dig(e, 'secretRef', 'name')));
    }
  }
  for (const { node: v } of items(get(podSpec, 'volumes'))) {
    push(configLink('configmap', dig(v, 'configMap', 'name')));
    push(configLink('secret', dig(v, 'secret', 'secretName')));
  }
  return makeNode({
    ...meta,
    document,
    kind,
    image: containers.find((c) => c.image)?.image ?? null,
    ports,
    detail: { labels: scalarMap(dig(template, 'metadata', 'labels')), containers, env },
    links,
  });
}

function service(document, meta, top) {
  const spec = get(top, 'spec');
  const selectorNode = get(spec, 'selector');
  const selector = scalarMap(selectorNode);
  const links = [];
  const keys = Object.keys(selector).sort();
  if (keys.length > 0) {
    links.push({
      kind: 'selector',
      target: keys.map((k) => `${k}=${selector[k]}`).join(','),
      line: lineOf(inner(selectorNode)),
      detail: { selector },
    });
  }
  const ports = [];
  for (const { node: p } of items(get(spec, 'ports'))) {
    const port = scalar(get(p, 'port'));
    if (port === null) continue;
    const target = scalar(get(p, 'targetPort'));
    const protocol = scalar(get(p, 'protocol'));
    ports.push(`${port}${target !== null ? `:${target}` : ''}${protocol ? `/${protocol}` : ''}`);
  }
  return makeNode({ ...meta, document, kind: 'service', ports, detail: { type: scalar(get(spec, 'type')) }, links });
}

/** A backend (networking.k8s.io/v1 `service.name` or v1beta1 `serviceName`) as a link, or null. */
function backendLink(backend, where) {
  const nameNode = dig(backend, 'service', 'name') ?? get(backend, 'serviceName');
  const name = scalar(nameNode);
  if (name === null) return null;
  const port =
    scalar(dig(backend, 'service', 'port', 'number')) ??
    scalar(dig(backend, 'service', 'port', 'name')) ??
    scalar(get(backend, 'servicePort'));
  return { kind: 'backend', target: name, line: lineOf(nameNode), detail: compact({ ...where, port }) };
}

function ingress(document, meta, top) {
  const spec = get(top, 'spec');
  const links = [];
  const push = (l) => l && links.push(l);
  push(backendLink(get(spec, 'defaultBackend') ?? get(spec, 'backend'), {}));
  for (const { node: rule } of items(get(spec, 'rules'))) {
    const host = scalar(get(rule, 'host'));
    for (const { node: p } of items(dig(rule, 'http', 'paths'))) {
      push(backendLink(get(p, 'backend'), { host, path: scalar(get(p, 'path')) }));
    }
  }
  return makeNode({ ...meta, document, kind: 'ingress', links });
}

/** ConfigMap / Secret: key names only, never the data. */
function configObject(document, kind, meta, top) {
  const dataKeys = kind === 'secret' ? ['data', 'stringData'] : ['data', 'binaryData'];
  const keys = dataKeys.flatMap((k) => keysOf(get(top, k)));
  const detail = { keys };
  if (kind === 'secret') detail.type = scalar(get(top, 'type'));
  return makeNode({ ...meta, document, kind, detail });
}

function extractKubernetes(documents) {
  const nodes = [];
  for (const { index, top } of documents) {
    const kindPair = pairs(top).find((p) => p.key === 'kind');
    const kind = kindPair ? K8S_KINDS[scalar(kindPair.value)] : undefined;
    if (!kind) continue;
    const metadata = get(top, 'metadata');
    const name = scalar(get(metadata, 'name'));
    if (name === null || name === '') continue;
    const meta = { name, namespace: scalar(get(metadata, 'namespace')), line: kindPair.line };
    if (kind === 'deployment' || kind === 'statefulset') nodes.push(workload(index, kind, meta, top));
    else if (kind === 'service') nodes.push(service(index, meta, top));
    else if (kind === 'ingress') nodes.push(ingress(index, meta, top));
    else nodes.push(configObject(index, kind, meta, top));
  }
  return nodes;
}

// --- entry point ------------------------------------------------------------------

/**
 * @typedef {{kind: string, target: string, line: number, detail: object}} InfraLink
 * @typedef {{document: number, kind: string, name: string, namespace: string|null, image: string|null,
 *            ports: string[]|null, line: number, detail: object, links: InfraLink[]}} InfraNode
 */

/**
 * Reads the infrastructure of one YAML blob. Never throws.
 *
 * @param {{text: string|null, paths: string[], grammars: import('./grammarLoader.js').GrammarRegistry}} input
 * @returns {{format: 'compose'|'kubernetes'|null, nodes: InfraNode[], unparsed: {line: number, error: string}|null}}
 */
export function extractInfra({ text, paths, grammars }) {
  const format = infraFormatOf(paths, text);
  if (!format) return { format: null, nodes: [], unparsed: null };
  const { error } = grammars.get(INFRA_GRAMMAR);
  if (error) return { format, nodes: [], unparsed: { line: 1, error } };

  let tree = null;
  try {
    tree = grammars.parse(INFRA_GRAMMAR, text);
    const root = tree.rootNode;
    if (root.hasError) {
      const bad = firstErrorNode(root);
      const what = bad.isMissing ? `missing ${bad.type}` : 'unexpected input';
      const line = bad.startPosition.row + 1;
      return { format, nodes: [], unparsed: { line, error: `YAML parse error at line ${line}: ${what}` } };
    }
    const documents = [];
    let index = 0;
    for (const doc of root.namedChildren) {
      if (!doc || doc.type !== 'document') continue;
      const top = doc.namedChildren.find((c) => c && WRAPPERS.has(c.type)) ?? null;
      if (top && isMapping(top)) documents.push({ index, top });
      index++;
    }
    const nodes = format === 'compose' ? extractCompose(documents) : extractKubernetes(documents);
    return { format, nodes, unparsed: null };
  } catch (err) {
    return { format, nodes: [], unparsed: { line: 1, error: err instanceof Error ? err.message : String(err) } };
  } finally {
    if (tree) tree.delete();
  }
}
