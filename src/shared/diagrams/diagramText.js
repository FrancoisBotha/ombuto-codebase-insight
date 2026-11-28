// Shared pieces of the Mermaid and PlantUML generators (CDIAG-008, FR-116,
// NFR-032): escaping, identifiers, stable ordering and options. Pure module,
// no I/O, no dependencies.
//
// Escaping (NFR-032). Names, types and labels come from the analysed repo
// and may be hostile, so the generators never use them as identifiers (boxes
// and nodes get generated ids: e1, c1, n1, E1, C1, N1) and only put them in
// label positions, escaped like this:
//   1. cleanText: control characters, line and paragraph separators become
//      spaces (no input can start a new line), format characters (bidi
//      overrides, zero-width spaces) are dropped, runs of whitespace collapse
//      to one space, and the ends are trimmed.
//   2. Every character outside a small safe set (letters, digits, space and
//      _ . , / @ -) is written as a numeric character reference: '#34;' in
//      Mermaid, '<U+0022>' in PlantUML (which also escapes '@', so
//      '@enduml' can never appear). The safe set holds no quote, bracket,
//      brace, pipe, colon, semicolon, '#', '%', '<', '>', '&', '\', '$', '!',
//      '*', '~', '=', '`' or quote mark, so the output cannot close a label,
//      start a comment or directive, or carry HTML, Creole or Markdown.
//   3. '_', '.', '/' and '-' next to the same character are escaped too
//      (Creole '__underline__', '//italic//', '--strike--' and the '..' /
//      '--' / '__' member separators), and so is a leading '-' (a private
//      member marker).
// Escaped text decodes back to the cleaned text, so labels still read as
// written. Stereotypes keep only letters, digits, spaces and '_', since they
// sit between '<<' and '>>'.
//
// Ordering (FR-116): boxes and nodes by id, rows in the model's declaration
// order, edges by (from, to, kind, id), commits in topological order (oldest
// first, ties in the model's order). The same model and options give the
// same bytes.
import { compareEdges, compareStrings } from './diagramModel.js';

const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const FORMAT = /\p{Cf}/gu;
const MERMAID_SAFE = /^[\p{L}\p{N} _.,/@-]$/u;
const PLANTUML_SAFE = /^[\p{L}\p{N} _.,/-]$/u;
const PAIRED = new Set(['_', '.', '/', '-']);

/** Repo text as one tidy line: no control or format characters, single spaces, trimmed. */
export function cleanText(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(CONTROL, ' ').replace(FORMAT, '').replace(/\s+/g, ' ').trim();
}

function escapeWith(value, safe, encode) {
  const chars = [...cleanText(value)];
  let out = '';
  chars.forEach((ch, i) => {
    const paired = PAIRED.has(ch) && (chars[i - 1] === ch || chars[i + 1] === ch);
    const leadingDash = ch === '-' && i === 0;
    out += safe.test(ch) && !paired && !leadingDash ? ch : encode(ch.codePointAt(0));
  });
  return out;
}

/** Repo text for a Mermaid label: '#<decimal>;' for anything outside the safe set. */
export function mermaidText(value, fallback = '') {
  return escapeWith(value, MERMAID_SAFE, (cp) => `#${cp};`) || fallback;
}

/** Repo text for a PlantUML label: '<U+XXXX>' for anything outside the safe set. */
export function plantUmlText(value, fallback = '') {
  return escapeWith(value, PLANTUML_SAFE, (cp) => `<U+${cp.toString(16).toUpperCase().padStart(4, '0')}>`) || fallback;
}

/** Label used when a name is empty. */
export const UNNAMED = 'unnamed';

/**
 * A bare word for places that take no quoted text (Mermaid erDiagram
 * attribute types and names): [A-Za-z0-9_], not starting with a digit, never
 * the key words PK / FK / UK.
 */
export function identifierWord(value, fallback) {
  let w = cleanText(value).replace(/[^A-Za-z0-9_]/g, '_');
  if (w === '') w = fallback;
  if (/^[0-9]/.test(w)) w = `_${w}`;
  if (/^(PK|FK|UK)$/i.test(w)) w = `${w}_`;
  return w;
}

/** A stereotype or annotation: letters, digits, single spaces and '_' only; '' when nothing is left. */
export function stereotypeWord(value) {
  return cleanText(value)
    .replace(/[^\p{L}\p{N} _]/gu, '')
    .replace(/_+/g, '_')
    .replace(/ +/g, ' ')
    .trim();
}

/** A weight or confidence: integers as written, other numbers to two decimals; '' for anything else. */
export function formatNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}

const VISIBILITY = new Map([
  ['public', '+'],
  ['private', '-'],
  ['protected', '#'],
  ['package', '~'],
]);

/** UML visibility marker (+ - # ~), '' when unknown. Both formats use the same markers. */
export const visibilityMarker = (visibility) => VISIBILITY.get(visibility) ?? '';

/** Generator options with defaults: direction 'LR' | 'TB' (flowcharts and components), title on. */
export function normaliseOptions(options) {
  const o = options ?? {};
  return { direction: o.direction === 'TB' ? 'TB' : 'LR', title: o.title !== false };
}

/** Elements with an id, ordered by id (a copy). */
export function sortById(elements) {
  return (Array.isArray(elements) ? elements : []).filter((e) => e && typeof e.id === 'string').sort((a, b) => compareStrings(a.id, b.id));
}

/** Generated ids for sorted elements: Map<model id, `${prefix}${n}`>. */
export function idMap(sorted, prefix) {
  const ids = new Map();
  for (const e of sorted) if (!ids.has(e.id)) ids.set(e.id, `${prefix}${ids.size + 1}`);
  return ids;
}

/** The first element per id (a model should not repeat ids; if it does, the first wins). */
export function uniqueById(sorted) {
  const seen = new Set();
  return sorted.filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)));
}

/** Edges whose two ends are shown, ordered by (from, to, kind, id) (a copy). */
export function edgesBetween(edges, ids) {
  return (Array.isArray(edges) ? edges : [])
    .filter((e) => e && ids.has(e.from) && ids.has(e.to))
    .map((e) => ({ ...e, from: String(e.from), to: String(e.to), kind: String(e.kind ?? ''), id: String(e.id ?? '') }))
    .sort(compareEdges);
}

/** A row's flags that are set, in model order. */
export const rowFlags = (row) => new Set(Array.isArray(row?.flags) ? row.flags : []);

/** The text of a foreign-key connector: the constraint name, else the referencing columns. */
export function foreignKeyLabel(edge) {
  if (edge.label !== null && edge.label !== undefined && cleanText(edge.label) !== '') return edge.label;
  const cols = Array.isArray(edge.attrs?.fromColumns) ? edge.attrs.fromColumns.filter((c) => typeof c === 'string') : [];
  return cols.length > 0 ? cols.join(', ') : 'references';
}

/** Edge kinds drawn dotted in infrastructure diagrams (a resource used, not a call). */
export const INFRA_DOTTED = new Set(['volume', 'network', 'config']);

/**
 * Test map node text (STAPI-005): a module of the repo view with its tested
 * share ('src/orders, 2 of 3 tested'), else the file path.
 */
export function testMapNodeText(n) {
  const a = n?.attrs ?? {};
  if (n?.kind !== 'module') return n?.label;
  const name = cleanText(n.label) || UNNAMED;
  return Number(a.analysable) > 0 ? `${name}, ${Number(a.tested) || 0} of ${Number(a.analysable)} tested` : `${name}, not analysed`;
}

/** Test map status and its Mermaid class name, in declaration order. */
export const TEST_MAP_CLASSES = Object.freeze([
  ['tested', 'tested'],
  ['partial', 'partial'],
  ['untested', 'untested'],
  ['not_analysed', 'notanalysed'],
  ['test', 'test'],
]);

/**
 * Light-theme tone colours for the exported test map: the Code Quality
 * missing-tests tones in src/renderer/assets/ds/colors.css (green, yellow,
 * red, neutral), test files in blue.
 */
export const TEST_MAP_COLOURS = Object.freeze({
  tested: Object.freeze({ fill: '#dcfce7', stroke: '#166534' }),
  partial: Object.freeze({ fill: '#fff3cd', stroke: '#856404' }),
  untested: Object.freeze({ fill: '#fde8ea', stroke: '#7f1d1d' }),
  not_analysed: Object.freeze({ fill: '#e1e4e8', stroke: '#44546f' }),
  test: Object.freeze({ fill: '#e6f0ff', stroke: '#3451a3' }),
});

/** Arrow and label text for a flowchart / component edge, Mermaid and PlantUML. */
export function graphEdgeStyle(type, e) {
  const attrs = e.attrs ?? {};
  if (type === 'infra') return { style: INFRA_DOTTED.has(e.kind) ? 'dotted' : 'solid', text: e.kind };
  if (type === 'cochange') {
    const conf = formatNumber(attrs.confidence ?? e.weight);
    return { style: attrs.noImport === true ? 'dotted-line' : 'line', text: `${conf}${attrs.noImport === true ? `${conf !== '' ? ' ' : ''}no import` : ''}` };
  }
  if (type === 'package_tree') return { style: e.kind === 'transitive' ? 'dotted' : 'solid', text: '' };
  // Test map (STAPI-005): solid when the test imports the file, dotted when it maps by name only.
  if (type === 'test_map') return { style: attrs.byImport === true ? 'solid' : 'dotted', text: typeof e.label === 'string' ? e.label : '' };
  const weight = typeof e.weight === 'number' && e.weight > 1 ? formatNumber(e.weight) : '';
  // Module graph (epic 48 FR-237): a test-only edge is dashed; it is never in a cycle.
  if (type === 'module_graph' && attrs.testOnly === true) return { style: 'dashed', text: weight };
  return { style: attrs.inCycle === true ? 'cycle' : 'solid', text: weight };
}

/** The completeness notes, as text. */
export const noteLabels = (model) => (Array.isArray(model.completeness?.notes) ? model.completeness.notes.map((n) => n?.label) : []);

/**
 * Commits in topological order, oldest first: every parent (inside the
 * shown set) before its children, ties broken by the model's order read
 * backwards (the model lists commits newest first). Returns
 * [{ commit, parents }] with parents filtered to shown, distinct shas.
 */
export function gitOrder(commits) {
  const list = (Array.isArray(commits) ? commits : []).filter((c) => c && typeof c.sha === 'string');
  const bySha = new Map();
  for (const c of list) if (!bySha.has(c.sha)) bySha.set(c.sha, c);
  const shas = [...bySha.keys()].reverse();
  const rank = new Map(shas.map((s, i) => [s, i]));
  const parentsOf = new Map();
  const children = new Map();
  const pending = new Map();
  for (const sha of shas) {
    const raw = Array.isArray(bySha.get(sha).parents) ? bySha.get(sha).parents : [];
    const parents = [...new Set(raw.filter((p) => bySha.has(p) && p !== sha))];
    parentsOf.set(sha, parents);
    pending.set(sha, parents.length);
    for (const p of parents) children.set(p, [...(children.get(p) ?? []), sha]);
  }
  const ready = shas.filter((s) => pending.get(s) === 0);
  const order = [];
  const done = new Set();
  while (ready.length > 0) {
    ready.sort((a, b) => rank.get(a) - rank.get(b));
    const sha = ready.shift();
    order.push(sha);
    done.add(sha);
    for (const child of children.get(sha) ?? []) {
      pending.set(child, pending.get(child) - 1);
      if (pending.get(child) === 0) ready.push(child);
    }
  }
  // A cycle cannot come from git; if a model has one, its commits follow in model order.
  for (const sha of shas) if (!done.has(sha)) order.push(sha);
  return order.map((sha) => ({ commit: bySha.get(sha), parents: parentsOf.get(sha) }));
}

/**
 * Lane plan for a git graph: each commit continues its first parent's lane
 * unless another child already did, else it starts a new lane branched at
 * that parent; extra root commits start lanes before the first commit.
 * Returns { order, laneOf, branchesAt, startLanes } with lane 0 the first.
 */
export function planLanes(order) {
  const laneOf = new Map();
  const continued = new Set();
  const branchesAt = new Map();
  const startLanes = [];
  let lanes = 0;
  for (const { commit, parents } of order) {
    const first = parents[0];
    let lane;
    if (first === undefined) {
      lane = lanes++;
      if (lane > 0) startLanes.push(lane);
    } else if (!continued.has(first)) {
      lane = laneOf.get(first);
      continued.add(first);
    } else {
      lane = lanes++;
      branchesAt.set(first, [...(branchesAt.get(first) ?? []), lane]);
    }
    laneOf.set(commit.sha, lane);
  }
  return { order, laneOf, branchesAt, startLanes };
}
