// "+ Generate diagram" (CDIAG-011, epic 17 FR-118): the type and scope
// choices, the request the dialog sends to store.openDiagram, path
// suggestions, and the "showing N of M" notice for a result over the box /
// node limit. The scopes each type takes come from TYPE_SCOPES
// (src/shared/diagrams/diagramModel.js); main validates the scope again
// (src/main/diagrams/diagramQueries.js normaliseScope). Pure, no I/O.
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, TYPE_SCOPES } from '../../shared/diagrams/diagramModel.js';

export const SCOPE_LABELS = Object.freeze({
  repo: 'Whole repository',
  module: 'Module',
  folder: 'Folder',
  file: 'File',
  lockfile: 'Lockfile',
  range: 'Recent commits',
});

const PATH_SCOPES = new Set(['module', 'folder', 'file', 'lockfile']);

const PATH_HINTS = Object.freeze({
  module: 'src/billing',
  folder: 'src/models (empty for the repository root)',
  file: 'src/billing/invoice.ts',
  lockfile: 'package-lock.json',
});

/** What the "showing N of M" notice counts, per type. */
const ELEMENT_NOUNS = Object.freeze({
  erd: 'tables',
  class: 'types',
  infra: 'objects',
  module_graph: 'modules',
  import_neighbourhood: 'files',
  cochange: 'files',
  package_tree: 'packages',
  git_graph: 'commits',
});

const NO_LIST_REASON = 'No analysed repository is open';

/**
 * Every computed type, in gallery order, with whether it can be generated now.
 * @param {{groups?: Array<{type: string, available: boolean, reason: string|null}>}|null} list  diagrams:list
 * @returns {Array<{type: string, label: string, available: boolean, reason: string|null, scopes: string[]}>}
 */
export function generateTypeOptions(list) {
  const groups = new Map((Array.isArray(list?.groups) ? list.groups : []).map((g) => [g.type, g]));
  return DIAGRAM_TYPES.map((type) => {
    const g = groups.get(type);
    const available = g ? g.available !== false : false;
    return { type, label: DIAGRAM_LABELS[type], available, reason: available ? null : (g?.reason ?? NO_LIST_REASON), scopes: [...TYPE_SCOPES[type]] };
  });
}

/**
 * The scopes a type allows, in TYPE_SCOPES order (the first is the default).
 * @returns {Array<{kind: string, label: string, needsPath: boolean}>}
 */
export function scopeOptions(type) {
  return (TYPE_SCOPES[type] ?? []).map((kind) => ({ kind, label: SCOPE_LABELS[kind] ?? kind, needsPath: PATH_SCOPES.has(kind) }));
}

/** Placeholder text for the path field of a scope kind. */
export const pathHint = (kind) => PATH_HINTS[kind] ?? '';

function normalisePath(path) {
  let p = String(path ?? '').trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * The diagram to open for the dialog's choices.
 * @param {{type: string, scopeKind: string, path?: string}} choice
 * @returns {{ok: boolean, type: string, scope: object|null, error: string|null}}
 */
export function generateRequest({ type, scopeKind, path } = {}) {
  const fail = (error) => ({ ok: false, type, scope: null, error });
  if (!DIAGRAM_TYPES.includes(type)) return fail('Pick a diagram type');
  if (!(TYPE_SCOPES[type] ?? []).includes(scopeKind)) {
    return fail(`${DIAGRAM_LABELS[type]} takes a ${TYPE_SCOPES[type].map((k) => SCOPE_LABELS[k].toLowerCase()).join(' or ')} scope`);
  }
  if (!PATH_SCOPES.has(scopeKind)) return { ok: true, type, scope: { kind: scopeKind, path: null }, error: null };
  const p = normalisePath(path);
  if (p === '' && scopeKind !== 'folder') return fail(`Enter the ${SCOPE_LABELS[scopeKind].toLowerCase()} path`);
  return { ok: true, type, scope: { kind: scopeKind, path: p }, error: null };
}

/**
 * Known paths for a scope kind: the scopes of the gallery's cards of that
 * kind (class diagram modules, lockfiles, …), plus the file open on Files for
 * a file scope. Sorted, without duplicates.
 * @param {object|null} list  diagrams:list
 * @param {string} type
 * @param {string} kind
 * @param {{currentFile?: string|null}} [extra]
 */
export function pathSuggestions(list, type, kind, { currentFile = null } = {}) {
  if (!PATH_SCOPES.has(kind)) return [];
  const out = new Set();
  for (const g of Array.isArray(list?.groups) ? list.groups : []) {
    for (const d of Array.isArray(g.diagrams) ? g.diagrams : []) {
      if (d?.scope?.kind === kind && typeof d.scope.path === 'string' && d.scope.path !== '') out.add(d.scope.path);
    }
  }
  if (kind === 'file' && typeof currentFile === 'string' && currentFile !== '') out.add(currentFile);
  return [...out].sort();
}

/**
 * The notice for a result over the box / node limit: "Showing N of M tables,
 * the largest. Narrow the scope to see the rest." Null when nothing was left
 * out.
 * @returns {{shown: number, total: number, text: string}|null}
 */
export function truncationNotice(model) {
  const c = model?.completeness;
  if (!c || c.truncated !== true) return null;
  const shown = Number(c.shown) || 0;
  const total = Number(c.total) || 0;
  const noun = ELEMENT_NOUNS[model.type] ?? (DIAGRAM_KIND[model.type] === 'box' ? 'boxes' : 'nodes');
  return { shown, total, text: `Showing ${shown} of ${total} ${noun}, the largest. Narrow the scope to see the rest.` };
}
