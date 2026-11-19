// Architecture → C4 · Containers view model (epic 18 AIDIAG-007, FR-123, FR-127).
//
// Input: a diagrams:getAi result for kind 'c4' (src/main/ai/aiDiagramIpc.js):
//   { provider, model, commitSha, createdAt (seconds), dropped, outOfDate,
//     skeleton: { elements: [{ id, kind, label, detail }] } | null,
//     diagram: { title?, containers: [{ id, name, description?, technology?, members }],
//                externals: [{ id, name?, description? }], relationships: [{ from, to, label? }] } }
// The diagram was validated in main, so every id is a skeleton id or a
// container id. Here it becomes:
//   - nodes: containers (blue-bordered systems, or raised database cards)
//     inside a dashed system boundary; externals (dashed grey) and people
//     (round) outside it; a skeleton element a relationship names but no
//     container holds is shown on its own with its code label;
//   - edges: relationships with member ends mapped to their container,
//     labelled, de-duplicated, self-links dropped;
//   - the inspector's relationship list for a selected node;
//   - the indigo notice strip (model, dropped count, out of date) and meta line.
// Labels stay strings: the view renders them as text, never as HTML (NFR-036).
import { seg } from './viewHelpers.js';
import { aiProviderLabel } from './explainModel.js';

export const C4_NODE_W = 180;
export const C4_NODE_H = 80;
const CELL_W = 240;
const CELL_H = 150;
const MARGIN = 60;
const PAD = 20;
const LABEL_SPACE = 30;
const MAX_COLS = 3;

const DB_RE = /\b(postgres(ql)?|mysql|mariadb|sqlite|mongo(db)?|redis|cassandra|couchdb|dynamo(db)?|elasticsearch|opensearch|memcached?|neo4j|clickhouse|cockroach(db)?|mssql|sql server|oracle|database|db)\b/i;

// Graph node steps (src/shared/ipcChannels.js DIAGRAMS_AI_EVENT).
const STEP_LABELS = Object.freeze({
  building_skeleton: 'Building skeleton',
  retrieving: 'Retrieving snippets',
  checking: 'Checking with the outbound guard',
  loading: 'Loading model',
  generating: 'Generating',
  validating: 'Validating',
  storing: 'Saving',
});

/** The label for a diagram graph step; unknown steps show as they are. */
export const aiDiagramStepLabel = (step) => STEP_LABELS[step] ?? String(step ?? '');

const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v : null);
const list = (v) => (Array.isArray(v) ? v : []);

/** Inline style per node kind, following the handoff. */
export function c4NodeStyle(kind, selected = false) {
  const base = { borderRadius: '8px', borderStyle: 'solid', borderColor: 'var(--om-blue)', background: 'var(--om-tone-eval-bg)', boxShadow: 'none' };
  let s;
  if (kind === 'person') s = { ...base, borderRadius: '999px', background: 'var(--om-tone-blue-bg)' };
  else if (kind === 'external') s = { ...base, borderStyle: 'dashed', borderColor: 'var(--om-gray-400)', background: 'var(--om-tone-neutral-bg)' };
  else if (kind === 'database') s = { ...base, background: 'var(--om-card-raised)', boxShadow: '0 2px 6px rgba(0,0,0,.35)' };
  else s = base;
  return selected ? { ...s, borderColor: 'var(--om-mint)' } : s;
}

function isDatabase(container, elementById) {
  if (DB_RE.test(`${container.technology ?? ''} ${container.name ?? ''}`)) return true;
  const members = list(container.members).map((id) => elementById.get(id)).filter(Boolean);
  return members.length > 0 && members.every((m) => m.kind === 'infra' && DB_RE.test(`${m.label ?? ''} ${m.detail ?? ''}`));
}

function elementNode(id, element, override = {}) {
  const kind = element?.kind === 'person' ? 'person' : element?.kind === 'external' ? 'external' : null;
  const title = text(override.name) ?? text(element?.label) ?? id;
  if (kind === 'person') return { id, kind, title, sub: 'Person', desc: text(override.description) ?? '', inBoundary: false };
  if (kind === 'external') return { id, kind, title, sub: 'External System', desc: text(override.description) ?? '', inBoundary: false };
  const db = element?.kind === 'infra' && DB_RE.test(`${element.label ?? ''} ${element.detail ?? ''}`);
  return { id, kind: db ? 'database' : 'container', title, sub: db ? 'Database' : 'Container', desc: text(element?.detail) ?? '', inBoundary: true };
}

/**
 * The C4 canvas for a stored result: nodes (with x / y centres), edges (with
 * line ends and label positions), the system boundary and the canvas size.
 * Null when there is no diagram.
 */
export function buildC4View(result) {
  const diagram = result?.diagram;
  if (!diagram || typeof diagram !== 'object') return null;
  const elements = list(result.skeleton?.elements);
  const elementById = new Map(elements.map((e) => [e.id, e]));

  const nodes = [];
  const nodeById = new Map();
  const add = (n) => {
    if (nodeById.has(n.id)) return;
    nodeById.set(n.id, n);
    nodes.push(n);
  };
  const owner = new Map();
  for (const c of list(diagram.containers)) {
    if (!c || typeof c.id !== 'string') continue;
    const db = isDatabase(c, elementById);
    const tech = text(c.technology);
    add({
      id: c.id,
      kind: db ? 'database' : 'container',
      title: text(c.name) ?? c.id,
      sub: (db ? 'Database' : 'Container') + (tech ? ` · ${tech}` : ''),
      desc: text(c.description) ?? '',
      inBoundary: true,
      members: list(c.members).filter((m) => typeof m === 'string').map((m) => text(elementById.get(m)?.label) ?? m),
    });
    for (const m of list(c.members)) if (!owner.has(m)) owner.set(m, c.id);
  }
  for (const x of list(diagram.externals)) {
    if (!x || typeof x.id !== 'string' || owner.has(x.id)) continue;
    const el = elementById.get(x.id);
    add(elementNode(x.id, el?.kind === 'person' ? el : { ...el, kind: 'external' }, x));
  }

  const endOf = (id) => {
    if (typeof id !== 'string') return null;
    if (nodeById.has(id)) return id;
    if (owner.has(id)) return owner.get(id);
    if (elementById.has(id)) {
      add(elementNode(id, elementById.get(id)));
      return id;
    }
    return null;
  };
  const rels = [];
  const seen = new Set();
  for (const r of list(diagram.relationships)) {
    const from = endOf(r?.from);
    const to = endOf(r?.to);
    if (!from || !to || from === to) continue;
    const label = text(r.label) ?? '';
    const key = `${from}\u0000${to}\u0000${label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rels.push({ from, to, label });
  }

  // Layout: containers in a grid inside the boundary, people above it,
  // externals in a column to its right.
  const inside = nodes.filter((n) => n.inBoundary);
  const people = nodes.filter((n) => n.kind === 'person');
  const outside = nodes.filter((n) => !n.inBoundary && n.kind !== 'person');
  const cols = Math.min(MAX_COLS, Math.max(1, Math.ceil(Math.sqrt(inside.length))));
  const rows = Math.max(1, Math.ceil(inside.length / cols));
  const bx = MARGIN;
  const by = people.length ? MARGIN + C4_NODE_H + 70 : MARGIN;
  const bw = cols * CELL_W + 2 * PAD;
  const bh = rows * CELL_H + 2 * PAD + LABEL_SPACE;
  inside.forEach((n, i) => {
    n.x = bx + PAD + CELL_W / 2 + (i % cols) * CELL_W;
    n.y = by + PAD + CELL_H / 2 + Math.floor(i / cols) * CELL_H;
  });
  people.forEach((n, i) => {
    n.x = bx + PAD + CELL_W / 2 + i * CELL_W;
    n.y = MARGIN + C4_NODE_H / 2;
  });
  const ex = bx + bw + 60 + C4_NODE_W / 2;
  outside.forEach((n, i) => {
    n.x = ex;
    n.y = by + PAD + CELL_H / 2 + i * CELL_H;
  });

  const pairs = new Set(rels.map((r) => `${r.from}>${r.to}`));
  const edges = rels.map((r, i) => {
    const A = nodeById.get(r.from);
    const B = nodeById.get(r.to);
    const both = pairs.has(`${r.to}>${r.from}`);
    const L = seg(A, B, C4_NODE_W / 2 + 6, C4_NODE_H / 2 + 6, both ? 8 : 0);
    return { key: i, ...r, ...L, tx: (L.x1 + L.x2) / 2, ty: (L.y1 + L.y2) / 2 - 6 };
  });

  const width = Math.max(bx + bw + MARGIN, outside.length ? ex + C4_NODE_W / 2 + MARGIN : 0, people.length ? bx + PAD + people.length * CELL_W + MARGIN : 0);
  const height = Math.max(by + bh + MARGIN, outside.length ? by + PAD + outside.length * CELL_H + MARGIN : 0);
  return {
    title: text(diagram.title) ?? 'C4 context and containers',
    nodes,
    edges,
    boundary: { x: bx, y: by, w: bw, h: bh },
    width,
    height,
  };
}

/** The node selected by default: the first container, else the first node. */
export function defaultC4Selection(view) {
  if (!view?.nodes?.length) return null;
  return (view.nodes.find((n) => n.inBoundary) ?? view.nodes[0]).id;
}

/** The inspector's relationships for node `id`: [{ dir: '→'|'←', other, label }]. */
export function c4Relationships(view, id) {
  if (!view) return [];
  const title = (nid) => view.nodes.find((n) => n.id === nid)?.title ?? nid;
  return view.edges
    .filter((e) => e.from === id || e.to === id)
    .map((e) => ({ dir: e.from === id ? '→' : '←', other: title(e.from === id ? e.to : e.from), label: e.label }));
}

const isoDate = (sec) => (Number.isFinite(sec) ? new Date(sec * 1000).toISOString().slice(0, 10) : '—');

/**
 * The indigo notice strip as in the Diagrams gallery: the model line, "N items
 * dropped by validation" and out of date when they apply, and the meta line
 * (AI-assisted · provider · model · commit · date). Null without a result.
 */
export function c4Notice(result) {
  if (!result) return null;
  const model = text(result.model) ?? 'the AI model';
  const n = Number.isFinite(result.dropped) ? result.dropped : 0;
  const commit = typeof result.commitSha === 'string' ? result.commitSha.slice(0, 7) : '—';
  return {
    text: `Structure traced from code; labels and grouping written by ${model}. Check against source before sharing.`,
    dropped: n > 0 ? `${n} item${n === 1 ? '' : 's'} dropped by validation` : null,
    outOfDate: result.outOfDate === true,
    meta: `AI-assisted · ${aiProviderLabel(result.provider)} · ${text(result.model) ?? '—'} · commit ${commit} · ${isoDate(result.createdAt)}`,
  };
}
