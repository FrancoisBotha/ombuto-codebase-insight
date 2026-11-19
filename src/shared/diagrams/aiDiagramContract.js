// The contract for AI-assisted diagrams (epic 18 AIDIAG-002: FR-120, FR-121,
// NFR-034). Pure module, no I/O: shared by the diagram graph in the main
// process and, later, the renderers.
//
// The code supplies the structure and the AI only interprets it. A skeleton
// builder (AIDIAG-003/004) turns database rows into a SKELETON; the model gets
// the skeleton and its snippets and returns JSON that follows the OUTPUT
// SCHEMA of the diagram kind; the validator (src/main/ai/diagramValidator.js)
// drops every ID that is not in the skeleton.
//
// ---------------------------------------------------------------------------
// Skeleton
// ---------------------------------------------------------------------------
//   {
//     kind      one of AI_DIAGRAM_KINDS
//     scopeRef  what it was built for: a route or function (sequence), a
//               computed diagram id (annotation), a module scope; '' = repo
//     elements  Element[]
//     edges     Edge[]
//     title?        what the prompt calls the diagram (AIDIAG-003)
//     completeness? { unit, shown, total, cap, truncated, edgesShown, edgesTotal }:
//                   what the per-provider skeleton cap kept (AIDIAG-003)
//   }
//   title and completeness are not part of the skeleton hash.
// Element: { id, kind, label, detail?, path, startLine, endLine }
//     detail    optional short facts for the prompt (file count, image, packages)
//     id        stable string ID, unique across elements and edges, derived
//               from the code (e.g. 'module:src/auth'), never from the model
//     kind      module | function | route | participant | infra | external |
//               symbol | ... (builder-defined, free text)
//     label     the code's own name for it
//     path      repo-relative file in raw_tree_entry the element comes from
//     startLine, endLine  1-based inclusive line range in that file
// Edge: { id, from, to, kind, label?, path, startLine, endLine }
//     from, to  element IDs
//     kind      import | call | type | link | ... (builder-defined)
//     path, startLine, endLine  the lines that create the edge
//
// ---------------------------------------------------------------------------
// Output (what the model returns), per kind — every ID is a skeleton ID
// unless noted. Optional `citations: [{path, startLine, endLine}]` may sit on
// any participant, message, container, external, domain, note, element or
// edge; they are checked against real raw_* lines.
// ---------------------------------------------------------------------------
//   sequence    { title?, participants: [{id, label?}], messages: [{id (edge), label?, returnLabel?}] }
//               messages in display order
//   c4          { title?, containers: [{id (new group id), name, description?, technology?, members: [element id]}],
//                 externals: [{id, name?, description?}],
//                 relationships: [{from, to, label?}] }  from/to: a container id or an element id
//   domain      { title?, domains: [{id (new group id), name, description?, members: [element id]}] }
//               every element ends up in exactly one domain or in Unassigned
//   annotation  { caption, notes: [{target (element or edge id), note}] }  at most MAX_ANNOTATION_NOTES notes
//   question    { title?, elements: [{id, label?}], edges: [{id, label?}] }

export const AI_DIAGRAM_KINDS = Object.freeze(['sequence', 'c4', 'domain', 'annotation', 'question']);

/** The most notes an annotation keeps (FR-125). */
export const MAX_ANNOTATION_NOTES = 12;

/** The domain every module the model did not place goes to (FR-124). */
export const UNASSIGNED_DOMAIN_ID = 'unassigned';
export const UNASSIGNED_DOMAIN_NAME = 'Unassigned';

export function isAiDiagramKind(kind) {
  return AI_DIAGRAM_KINDS.includes(kind);
}

// --- JSON output schemas ------------------------------------------------------

const str = { type: 'string' };
const citations = {
  type: 'array',
  items: {
    type: 'object',
    properties: { path: str, startLine: { type: 'integer' }, endLine: { type: 'integer' } },
    required: ['path', 'startLine', 'endLine'],
  },
};
const obj = (properties, required) => ({ type: 'object', properties: { ...properties, citations }, required });
const list = (items) => ({ type: 'array', items });

export const OUTPUT_SCHEMAS = Object.freeze({
  sequence: Object.freeze({
    type: 'object',
    properties: {
      title: str,
      participants: list(obj({ id: str, label: str }, ['id'])),
      messages: list(obj({ id: str, label: str, returnLabel: str }, ['id'])),
    },
    required: ['participants', 'messages'],
  }),
  c4: Object.freeze({
    type: 'object',
    properties: {
      title: str,
      containers: list(obj({ id: str, name: str, description: str, technology: str, members: list(str) }, ['id', 'name', 'members'])),
      externals: list(obj({ id: str, name: str, description: str }, ['id'])),
      relationships: list({ type: 'object', properties: { from: str, to: str, label: str }, required: ['from', 'to'] }),
    },
    required: ['containers', 'externals', 'relationships'],
  }),
  domain: Object.freeze({
    type: 'object',
    properties: {
      title: str,
      domains: list(obj({ id: str, name: str, description: str, members: list(str) }, ['id', 'name', 'members'])),
    },
    required: ['domains'],
  }),
  annotation: Object.freeze({
    type: 'object',
    properties: {
      caption: str,
      notes: list(obj({ target: str, note: str }, ['target', 'note'])),
    },
    required: ['caption', 'notes'],
  }),
  question: Object.freeze({
    type: 'object',
    properties: {
      title: str,
      elements: list(obj({ id: str, label: str }, ['id'])),
      edges: list(obj({ id: str, label: str }, ['id'])),
    },
    required: ['elements', 'edges'],
  }),
});

/** The JSON schema the model's output must follow for `kind`. */
export function outputSchemaFor(kind) {
  if (!isAiDiagramKind(kind)) throw new TypeError(`Unknown AI diagram kind: ${kind}`);
  return OUTPUT_SCHEMAS[kind];
}

// --- skeleton -----------------------------------------------------------------

const isPosInt = (n) => Number.isInteger(n) && n >= 1;
const isId = (s) => typeof s === 'string' && s !== '';

function assertLocated(item, what) {
  if (typeof item.path !== 'string' || item.path === '') throw new TypeError(`${what} ${item.id} has no file path`);
  if (!isPosInt(item.startLine) || !isPosInt(item.endLine) || item.startLine > item.endLine) {
    throw new TypeError(`${what} ${item.id} needs a line range with 1 <= startLine <= endLine`);
  }
}

/**
 * Throws a TypeError unless `skeleton` follows the skeleton contract: a known
 * kind, elements and edges with unique non-empty IDs, each with a file and a
 * line range, and edges between known elements.
 */
export function assertSkeleton(skeleton) {
  if (!skeleton || typeof skeleton !== 'object') throw new TypeError('A skeleton must be an object');
  if (!isAiDiagramKind(skeleton.kind)) throw new TypeError(`Unknown AI diagram kind: ${skeleton.kind}`);
  if (typeof (skeleton.scopeRef ?? '') !== 'string') throw new TypeError('A skeleton scopeRef must be a string');
  if (!Array.isArray(skeleton.elements) || !Array.isArray(skeleton.edges)) throw new TypeError('A skeleton needs elements and edges arrays');
  const seen = new Set();
  const elementIds = new Set();
  for (const e of skeleton.elements) {
    if (!e || !isId(e.id)) throw new TypeError('Every skeleton element needs a string id');
    if (seen.has(e.id)) throw new TypeError(`Duplicate skeleton id: ${e.id}`);
    seen.add(e.id);
    elementIds.add(e.id);
    assertLocated(e, 'Element');
  }
  for (const e of skeleton.edges) {
    if (!e || !isId(e.id)) throw new TypeError('Every skeleton edge needs a string id');
    if (seen.has(e.id)) throw new TypeError(`Duplicate skeleton id: ${e.id}`);
    seen.add(e.id);
    if (!elementIds.has(e.from) || !elementIds.has(e.to)) throw new TypeError(`Edge ${e.id} joins an element that is not in the skeleton`);
    assertLocated(e, 'Edge');
  }
  return skeleton;
}

/** The element and edge IDs of a skeleton, as Sets. */
export function skeletonIds(skeleton) {
  return {
    elements: new Set((skeleton?.elements ?? []).map((e) => e.id)),
    edges: new Set((skeleton?.edges ?? []).map((e) => e.id)),
  };
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .filter((k) => value[k] !== undefined)
        .sort()
        .map((k) => [k, sortKeys(value[k])]),
    );
  }
  return value;
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The canonical JSON of a skeleton: keys sorted, elements and edges sorted by
 * id. Its SHA-256 is the skeleton hash results are keyed by (FR-127).
 */
export function canonicalSkeletonJson(skeleton) {
  return JSON.stringify(
    sortKeys({
      kind: skeleton.kind,
      scopeRef: skeleton.scopeRef ?? '',
      elements: [...(skeleton.elements ?? [])].sort(byId),
      edges: [...(skeleton.edges ?? [])].sort(byId),
    }),
  );
}

// --- parsing model output -------------------------------------------------------

const REQUIRED_LISTS = Object.freeze({
  sequence: ['participants', 'messages'],
  c4: ['containers', 'externals', 'relationships'],
  domain: ['domains'],
  annotation: ['notes'],
  question: ['elements', 'edges'],
});

/**
 * Checks the top-level shape of parsed output for `kind`: an object with the
 * kind's required lists (and, for annotation, a caption string). Item-level
 * problems are the validator's job; they drop items, they don't fail the run.
 *
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkOutputShape(kind, value) {
  if (!isAiDiagramKind(kind)) throw new TypeError(`Unknown AI diagram kind: ${kind}`);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: 'the reply must be a JSON object' };
  for (const key of REQUIRED_LISTS[kind]) {
    if (!(key in value)) return { ok: false, reason: `the reply has no "${key}" list` };
    if (!Array.isArray(value[key])) return { ok: false, reason: `"${key}" must be a JSON array` };
  }
  if (kind === 'annotation' && typeof value.caption !== 'string') return { ok: false, reason: 'the reply has no "caption" string' };
  return { ok: true };
}

/** The JSON text in a reply: the whole reply, a fenced block, or the outermost {...}. */
function jsonCandidates(text) {
  const out = [text.trim()];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence) out.push(fence[1].trim());
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) out.push(text.slice(first, last + 1));
  return out;
}

/**
 * Parses the model's reply for `kind`. Accepts bare JSON, fenced JSON or JSON
 * with prose around it.
 *
 * @returns {{ok: true, value: object} | {ok: false, reason: string}}
 */
export function parseDiagramOutput(kind, text) {
  if (!isAiDiagramKind(kind)) throw new TypeError(`Unknown AI diagram kind: ${kind}`);
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: 'the reply was empty' };
  let parseError = null;
  for (const candidate of jsonCandidates(text)) {
    let value;
    try {
      value = JSON.parse(candidate);
    } catch (err) {
      parseError ??= err.message;
      continue;
    }
    const shape = checkOutputShape(kind, value);
    return shape.ok ? { ok: true, value } : shape;
  }
  return { ok: false, reason: `the reply is not valid JSON (${parseError})` };
}
