// The ways into the Epic 20 diagrams (STAPI-009, epic 20 FR-143): state
// machines, the test map, the route surface and module API. Pure helpers for
// DiagramsView, GenerateDiagramDialog, QualityView and ArchitectureView,
// reading the diagrams:list stateGroups, testGroups, surfaceGroups and
// apiGroups through the per-type gallery helpers:
//   stateTestApiGroups            the gallery groups in order (State machines,
//                                 Test map, then the API surface section:
//                                 Route surface and Module API), each only
//                                 when it has cards; the first group of the
//                                 API surface section carries its heading
//   stateTestApiGenerateOptions   "+ Generate diagram": the four types, each
//                                 disabled with the reason when it has no data
//   stateTestApiScopeOptions      the scope picker per type: machine; module,
//                                 folder or repo; repo; module
//   machineChoices                the state machines to pick from
//   stateTestApiPathSuggestions   known module paths for the path field
//   stateTestApiGenerateRequest   the { type, scope } to open, or what is missing
//   testMapEntryScope             Code Quality → Test map: the current scope
//                                 (the repository when there is none)
//   moduleApiEntryScope           Architecture inspector → Public API
// main validates every scope again (src/main/diagrams/). Pure module, no I/O.
import { stateMachineGroup, NO_MACHINES_NOTE } from './stateDiagramViewModel.js';
import { testMapGroup } from './testMapViewModel.js';
import { moduleApiGroup } from './moduleApiViewModel.js';
import { routeSurfaceGroup } from './routeSurfaceViewModel.js';
import { NO_ROUTES_NOTE } from './callDiagramViewModel.js';
import { STATE_MACHINE_LABEL } from '../../shared/diagrams/stateMachineModel.js';
import { TEST_MAP_LABEL } from '../../shared/diagrams/testMapModel.js';
import { ROUTE_SURFACE_LABEL } from '../../shared/diagrams/routeSurfaceModel.js';
import { API_DIAGRAM_LABELS } from '../../shared/diagrams/moduleApiModel.js';

/** The gallery heading over Route surface and Module API. */
export const API_SURFACE_LABEL = 'API surface';

/** The Epic 20 types, in gallery and Generate order. */
export const STATE_TEST_API_TYPES = Object.freeze(['state_machine', 'test_map', 'route_surface', 'module_api']);

const NO_LIST_REASON = 'No analysed repository is open';
const NOT_YET = 'Not available yet';

/** Per type: the diagrams:list key, the gallery helper, the label and what the type needs. */
const TYPES = Object.freeze({
  state_machine: { listKey: 'stateGroups', group: stateMachineGroup, label: STATE_MACHINE_LABEL, needs: NO_MACHINES_NOTE, section: null },
  test_map: { listKey: 'testGroups', group: testMapGroup, label: TEST_MAP_LABEL, needs: 'Needs source files in a programming language.', section: null },
  route_surface: { listKey: 'surfaceGroups', group: routeSurfaceGroup, label: ROUTE_SURFACE_LABEL, needs: NO_ROUTES_NOTE, section: API_SURFACE_LABEL },
  module_api: { listKey: 'apiGroups', group: moduleApiGroup, label: API_DIAGRAM_LABELS.module_api, needs: 'Needs exported functions, classes or constants in TS/JS, Python, Java, C#, Go, Rust, Ruby, C or C++.', section: API_SURFACE_LABEL },
});

/** The scopes each type takes; the first is the default. */
const TYPE_SCOPES = Object.freeze({
  state_machine: Object.freeze(['machine']),
  test_map: Object.freeze(['module', 'folder', 'repo']),
  route_surface: Object.freeze(['repo']),
  module_api: Object.freeze(['module']),
});

const SCOPE_LABELS = Object.freeze({ machine: 'Machine', module: 'Module', folder: 'Folder', repo: 'Whole repository' });
const PATH_SCOPES = new Set(['module', 'folder']);

const str = (v) => (v === null || v === undefined ? '' : String(v));

/** Whether `type` is one of the Epic 20 types. */
export const isStateTestApiType = (type) => typeof type === 'string' && STATE_TEST_API_TYPES.includes(type);

/**
 * The gallery groups with data, in order. Each is the per-type group
 * ({ type, label, available, reason, note, cards }) plus `section` (the API
 * surface section, or null) and `heading` (the section heading on the
 * section's first group shown, else null).
 */
export function stateTestApiGroups(list, selectedKey) {
  const out = [];
  let headed = false;
  for (const type of STATE_TEST_API_TYPES) {
    const t = TYPES[type];
    const g = t.group(list, selectedKey);
    if (!g || !g.available || g.cards.length === 0) continue;
    const heading = t.section && !headed ? t.section : null;
    if (t.section) headed = true;
    out.push({ ...g, section: t.section, heading });
  }
  return out;
}

/**
 * "+ Generate diagram": the four types with whether each can be generated,
 * and why not.
 * @returns {Array<{type: string, label: string, available: boolean, reason: string|null, scopes: string[]}>}
 */
export function stateTestApiGenerateOptions(list) {
  return STATE_TEST_API_TYPES.map((type) => {
    const t = TYPES[type];
    let reason;
    if (!Array.isArray(list?.[t.listKey])) reason = NO_LIST_REASON;
    else {
      const g = t.group(list, null);
      if (!g) reason = NOT_YET;
      else if (!g.available) reason = str(g.reason) || NOT_YET;
      else if (g.cards.length === 0) reason = str(g.note) || t.needs;
      else reason = null;
    }
    return { type, label: t.label, available: reason === null, reason, scopes: [...TYPE_SCOPES[type]] };
  });
}

/** The scope picker of a type: [{ kind, label, needsPath }]. */
export function stateTestApiScopeOptions(type) {
  return (TYPE_SCOPES[type] ?? []).map((kind) => ({ kind, label: SCOPE_LABELS[kind] ?? kind, needsPath: PATH_SCOPES.has(kind) }));
}

/** The state machines to pick from: { value, label ('Order state machine · src/orders/x.ts'), scope }. */
export function machineChoices(list) {
  const g = Array.isArray(list?.stateGroups) ? list.stateGroups.find((x) => x?.type === 'state_machine') : null;
  if (!g || g.available === false || !Array.isArray(g.diagrams)) return [];
  return g.diagrams
    .filter((d) => d?.scope?.kind === 'machine')
    .map((d, i) => {
      const title = str(d.title) || STATE_MACHINE_LABEL;
      const source = str(d.source);
      return { value: String(i), label: source ? `${title} · ${source}` : title, inferred: d.inferred === true, scope: { ...d.scope } };
    });
}

/** Module paths of a diagrams:list group's cards. */
function cardPaths(list, listKey) {
  const out = [];
  for (const g of Array.isArray(list?.[listKey]) ? list[listKey] : []) {
    if (g?.available === false) continue;
    for (const d of Array.isArray(g?.diagrams) ? g.diagrams : []) {
      if (d?.scope?.kind === 'module' && typeof d.scope.path === 'string' && d.scope.path !== '') out.push(d.scope.path);
    }
  }
  return out;
}

/** Known paths for the path field: the modules with a card of the type. Sorted, no duplicates. */
export function stateTestApiPathSuggestions(list, type, kind) {
  if (!PATH_SCOPES.has(kind)) return [];
  const paths = type === 'module_api' ? cardPaths(list, 'apiGroups') : type === 'test_map' ? cardPaths(list, 'testGroups') : [];
  return [...new Set(paths)].sort();
}

function normalisePath(path) {
  let p = String(path ?? '').trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * The diagram to open for the dialog's choices.
 * @param {{type: string, scopeKind: string, path?: string, machine?: {scope: object}|null}} choice
 * @returns {{ok: boolean, type: string, scope: object|null, error: string|null}}
 */
export function stateTestApiGenerateRequest({ type, scopeKind, path, machine } = {}) {
  const fail = (error) => ({ ok: false, type, scope: null, error });
  if (!isStateTestApiType(type)) return fail('Pick a diagram type');
  const kinds = TYPE_SCOPES[type];
  if (!kinds.includes(scopeKind)) return fail(`${TYPES[type].label} takes a ${kinds.map((k) => SCOPE_LABELS[k].toLowerCase()).join(' or ')} scope`);
  if (scopeKind === 'machine') {
    if (!machine?.scope) return fail('Pick a state machine');
    return { ok: true, type, scope: { ...machine.scope }, error: null };
  }
  if (scopeKind === 'repo') return { ok: true, type, scope: { kind: 'repo', path: null }, error: null };
  const p = normalisePath(path);
  if (p === '' && scopeKind !== 'folder') return fail(`Enter the ${SCOPE_LABELS[scopeKind].toLowerCase()} path`);
  return { ok: true, type, scope: { kind: scopeKind, path: p }, error: null };
}

/**
 * Code Quality → Test map: the test map scope for the screen's current scope
 * ({ kind: 'module' | 'folder', path }), the repository when there is none.
 */
export function testMapEntryScope(scope = null) {
  if ((scope?.kind === 'module' || scope?.kind === 'folder') && typeof scope.path === 'string') {
    const p = normalisePath(scope.path);
    if (p !== '' || scope.kind === 'folder') return { kind: scope.kind, path: p };
  }
  return { kind: 'repo', path: null };
}

/** Architecture inspector → Public API: the module_api scope of a module, or null. */
export function moduleApiEntryScope(path) {
  return typeof path === 'string' && path !== '' ? { kind: 'module', path } : null;
}
