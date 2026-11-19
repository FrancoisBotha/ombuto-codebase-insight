// AIDIAG-001 spike: domain-map and C4 skeletons. A draft of what AIDIAG-003
// builds, kept small: plain data in, plain data out.
//
// Elements get short ids (m1.. modules, i1.. infra nodes, x1.. external
// systems) so the prompt and the model's answer spend few tokens on ids; ref
// ties each back to the real thing (module:<path>, the infra box id,
// package:<name>). Modules are numbered in path order, infra nodes in the
// order given, externals by name.
import { getDiagram } from '../../../src/main/diagrams/diagramQueries.js';

/**
 * A stand-in for resources/c4/known-externals.json (AIDIAG-003): npm package
 * names to external system names. Only what the bench repo needs; unknown
 * packages stay out of C4 (epic 18 §10).
 */
export const SPIKE_KNOWN_EXTERNALS = Object.freeze({
  npm: Object.freeze({
    mongoose: 'MongoDB',
    mongodb: 'MongoDB',
    'meilisearch': 'Meilisearch',
    redis: 'Redis',
    ioredis: 'Redis',
    stripe: 'Stripe',
    openai: 'OpenAI API',
    '@anthropic-ai/sdk': 'Anthropic API',
    '@google/generative-ai': 'Google Gemini API',
    '@google/genai': 'Google Gemini API',
    '@aws-sdk/client-s3': 'Amazon S3',
    '@aws-sdk/client-bedrock-runtime': 'Amazon Bedrock',
    '@azure/storage-blob': 'Azure Blob Storage',
    'firebase': 'Firebase',
    'firebase-admin': 'Firebase',
    nodemailer: 'SMTP mail server',
    'passport-google-oauth20': 'Google OAuth',
    'passport-github2': 'GitHub OAuth',
    'passport-facebook': 'Facebook OAuth',
    'passport-discord': 'Discord OAuth',
    'passport-apple': 'Apple Sign In',
    'openid-client': 'OpenID Connect provider',
    'passport-ldapauth': 'LDAP directory',
    '@langchain/openai': 'OpenAI API',
    '@langchain/anthropic': 'Anthropic API',
    '@langchain/google-genai': 'Google Gemini API',
    '@langchain/google-vertexai': 'Google Vertex AI',
    '@langchain/aws': 'Amazon Bedrock',
    '@modelcontextprotocol/sdk': 'MCP servers',
    '@librechat/agents': null,
    'tiktoken': null,
    'sharp': null,
    'pg': 'PostgreSQL',
    'mysql2': 'MySQL',
    'better-sqlite3': null,
    axios: null,
    '@node-saml/passport-saml': 'SAML identity provider',
    '@opentelemetry/sdk-node': 'OpenTelemetry collector',
  }),
  go: Object.freeze({
    'github.com/redis/go-redis/v9': 'Redis',
    'github.com/prometheus/client_golang': 'Prometheus',
    'go.opentelemetry.io/proto/otlp': 'OpenTelemetry collector',
  }),
});

const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

function moduleElements(modules) {
  const sorted = [...modules].sort(byPath);
  const ids = new Map();
  const elements = sorted.map((m, i) => {
    const id = `m${i + 1}`;
    ids.set(m.path, id);
    return { id, kind: 'module', label: m.path, ref: `module:${m.path}`, loc: m.loc ?? 0, files: m.fileCount ?? 0 };
  });
  return { elements, ids };
}

function moduleEdges(edges, ids) {
  const out = [];
  for (const e of edges) {
    const from = ids.get(e.from);
    const to = ids.get(e.to);
    if (from && to && from !== to) out.push({ from, to, weight: e.importCount ?? 1 });
  }
  return out;
}

/** The domain-map skeleton: the module graph. */
export function buildDomainSkeleton({ modules, edges }) {
  const { elements, ids } = moduleElements(modules);
  const e = moduleEdges(edges, ids);
  return { kind: 'domain', elements, edges: e, counts: { modules: elements.length, edges: e.length }, dropped: {} };
}

/** The C4 skeleton: modules, infrastructure nodes and the external systems the direct packages map to. */
export function buildC4Skeleton({ modules, edges, infra = [], packages = [], knownExternals = SPIKE_KNOWN_EXTERNALS }) {
  const { elements, ids } = moduleElements(modules);
  const e = moduleEdges(edges, ids);
  infra.forEach((n, i) => {
    elements.push({ id: `i${i + 1}`, kind: 'infra', label: n.label, ref: n.id, infraKind: n.kind, image: n.image ?? null });
  });
  const systems = new Map(); // name → packages
  let unknownPackages = 0;
  for (const p of packages) {
    const table = knownExternals[p.ecosystem] ?? {};
    const name = Object.hasOwn(table, p.name) ? table[p.name] : undefined;
    if (name === undefined) {
      unknownPackages += 1;
      continue;
    }
    if (name === null) continue; // known library, not an external system
    if (!systems.has(name)) systems.set(name, []);
    systems.get(name).push(p.name);
  }
  [...systems.keys()].sort().forEach((name, i) => {
    const pkgs = systems.get(name).sort();
    elements.push({ id: `x${i + 1}`, kind: 'external', label: name, ref: `package:${pkgs[0]}`, packages: pkgs });
  });
  const count = (k) => elements.filter((x) => x.kind === k).length;
  return {
    kind: 'c4',
    elements,
    edges: e,
    counts: { modules: count('module'), infra: count('infra'), externals: count('external'), edges: e.length, unknownPackages },
    dropped: {},
  };
}

/**
 * Caps a skeleton by element class: the largest modules by LOC, the first
 * infra nodes, the first externals, then the heaviest edges between kept
 * elements. dropped counts what the cap hid.
 */
export function capSkeleton(skeleton, { maxModules = Infinity, maxInfraNodes = Infinity, maxExternals = Infinity, maxEdges = Infinity } = {}) {
  const pick = (kind, max, rank) => {
    const all = skeleton.elements.filter((e) => e.kind === kind);
    const kept = rank ? [...all].sort(rank).slice(0, max) : all.slice(0, max);
    return { kept: new Set(kept.map((e) => e.id)), dropped: all.length - kept.length };
  };
  const mods = pick('module', maxModules, (a, b) => b.loc - a.loc || (a.label < b.label ? -1 : 1));
  const inf = pick('infra', maxInfraNodes);
  const ext = pick('external', maxExternals);
  const keep = new Set([...mods.kept, ...inf.kept, ...ext.kept]);
  const elements = skeleton.elements.filter((e) => keep.has(e.id));
  const between = skeleton.edges.filter((e) => keep.has(e.from) && keep.has(e.to));
  const edges = [...between].sort((a, b) => b.weight - a.weight).slice(0, maxEdges);
  // Keep the original edge order for a stable prompt.
  const kept = new Set(edges);
  return {
    ...skeleton,
    elements,
    edges: skeleton.edges.filter((e) => kept.has(e)),
    dropped: { modules: mods.dropped, infra: inf.dropped, externals: ext.dropped, edges: skeleton.edges.length - edges.length },
  };
}

/** One line per element, then one per edge. */
export function serialiseSkeleton(skeleton) {
  const lines = ['Elements:'];
  for (const e of skeleton.elements) {
    if (e.kind === 'module') lines.push(`${e.id} module ${e.label} (${e.files} files, ${e.loc} loc)`);
    else if (e.kind === 'infra') lines.push(`${e.id} infra ${e.infraKind} ${e.label}${e.image ? ` image=${e.image}` : ''}`);
    else lines.push(`${e.id} external ${e.label} (via ${e.packages.join(', ')})`);
  }
  lines.push('Imports (from -> to (count)):');
  for (const e of skeleton.edges) lines.push(`${e.from} -> ${e.to} (${e.weight})`);
  return lines.join('\n');
}

/**
 * Reads the skeleton inputs from an insight.db through the Epic 17 builders
 * (module_graph, infra) and metric_dependency (direct, non-dev packages).
 */
export function skeletonInputsFromDb(db, commitSha) {
  const graph = getDiagram(db, commitSha, 'module_graph', null, { limit: 10000 });
  const modules = graph.nodes.map((n) => ({ path: n.ref.path, loc: n.attrs.loc, fileCount: n.attrs.fileCount }));
  const edges = graph.edges.map((e) => ({ from: e.from.slice('module:'.length), to: e.to.slice('module:'.length), importCount: e.weight }));
  let infra = [];
  try {
    const d = getDiagram(db, commitSha, 'infra', null, { limit: 10000 });
    infra = d.available ? d.boxes.filter((b) => b.kind === 'service' || b.kind === 'deployment' || b.kind === 'statefulset').map((b) => ({
      id: b.id,
      label: b.label,
      kind: b.kind,
      image: b.rows.find((r) => r.kind === 'image')?.label ?? null,
    })) : [];
  } catch {
    infra = [];
  }
  const packages = db
    .prepare(
      `SELECT DISTINCT ecosystem, package AS name FROM metric_dependency
       WHERE commit_sha = ? AND is_direct = 1 AND is_dev = 0 ORDER BY ecosystem, package`,
    )
    .all(commitSha);
  return { modules, edges, infra, packages };
}
