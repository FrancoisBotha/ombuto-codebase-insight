// diagrams:list and diagrams:get (CDIAG-007, epic 17 FR-112, FR-118, FR-119):
// computed diagram models built in the main process from raw_* and metric_*
// rows for the analysed commit. No AI, no network, nothing writes. The model
// shape is documented in src/shared/diagrams/diagramModel.js; each builder in
// ./builders/ documents its boxes / nodes, ids and order.
//
// listDiagrams: every type in DIAGRAM_TYPES order, as a group { type, label,
// kind, stage, scopes, available, reason, diagrams }. A type is unavailable
// (diagrams [], reason set) until the stage it reads from has finished for
// the commit (TYPE_STAGES in ./diagramContext.js). Cards: one ERD when the
// repo has SQL tables, one class diagram per module with types, one
// infrastructure diagram when compose / Kubernetes objects exist, the module
// graph, one package tree per lockfile and the git graph. The import
// neighbourhood and co-change graph need a file or module, so they have no
// cards ("+ Generate diagram" and the entry points open them).
//
// getDiagram(type, scope, options): one model. options.limit caps boxes or
// nodes (default DEFAULT_BOX_LIMIT / DEFAULT_NODE_LIMIT); over it the
// largest elements are kept and completeness says "showing N of M".
// options.hops (import neighbourhood, 1 or 2), options.commits (git
// graph, capped at GIT_GRAPH_MAX_COMMITS) and options.includeTestOnly
// (module graph, default false: adds the test-only edges, epic 48
// FR-237). An unknown type or a scope the
// type does not take throws a TypeError; an unavailable type returns an
// empty model with available false and the reason.
//
// Epic 19 call types (CALLG-007, ./callDiagrams.js): the list also carries
// callGroups (call_graph, request_flow) and routes (every detected route:
// method, path, framework, file, line, scope); getDiagram takes 'call_graph'
// and 'request_flow' with a function or route scope.
//
// Epic 20 test map (STAPI-005, ./builders/testMap.js): the list also carries
// testGroups ([{ type: 'test_map', label, kind 'graph', stage 'transform',
// scopes, available, reason, diagrams }]: the repo card, then one card per
// module with source files, counts { tested, analysable }); getDiagram takes
// 'test_map' with a repo (default), module or folder scope.
//
// Epic 20 API types (STAPI-006, ./apiDiagrams.js): the list also carries
// apiGroups (module_api: one card per module with exported symbols);
// getDiagram takes 'module_api' with a module scope.
//
// Epic 20 state machines (STAPI-004, ./stateDiagrams.js): the list also
// carries stateGroups (state_machine: one card per metric_state_machine row,
// with the inferred flag and transition count); getDiagram takes
// 'state_machine' with a machine scope { kind: 'machine', path, name, line? }.
//
// Epic 20 route surface (STAPI-008, ./apiDiagrams.js): the list also carries
// surfaceGroups (route_surface: one repo card when routes or unmatched
// OpenAPI operations exist); getDiagram takes 'route_surface' with the repo
// scope (the default).
import {
  DIAGRAM_TYPES,
  DIAGRAM_KIND,
  DIAGRAM_LABELS,
  TYPE_SCOPES,
  SCOPE_REQUIRED,
  emptyDiagram,
  finishDiagram,
  elementLimit,
} from '../../shared/diagrams/diagramModel.js';
import { createDiagramContext, typeReason, TYPE_STAGES } from './diagramContext.js';
import { erdBuilder } from './builders/erd.js';
import { classBuilder } from './builders/classDiagram.js';
import { infraBuilder } from './builders/infra.js';
import { moduleGraphBuilder, importNeighbourhoodBuilder, cochangeBuilder } from './builders/structureGraphs.js';
import { packageTreeBuilder } from './builders/packageTree.js';
import { gitGraphBuilder } from './builders/gitGraph.js';
import { isCallDiagramType, CALL_DIAGRAM_TYPES } from '../../shared/diagrams/callDiagramModel.js';
import { emptyCallGroups, normaliseCallScope, unavailableCallDiagram, listCallDiagrams, getCallDiagram } from './callDiagrams.js';
import { testMapBuilder } from './builders/testMap.js';
import { TEST_DIAGRAM_TYPES, isTestDiagramType } from '../../shared/diagrams/testMapModel.js';
import { isApiDiagramType, API_DIAGRAM_TYPES, API_TYPE_SCOPES } from '../../shared/diagrams/moduleApiModel.js';
import { emptyApiGroups, listApiDiagrams, getApiDiagram, emptySurfaceGroups, listSurfaceDiagrams, getSurfaceDiagram } from './apiDiagrams.js';
import { STATE_DIAGRAM_TYPES, isStateDiagramType, emptyStateDiagram } from '../../shared/diagrams/stateMachineModel.js';
import { emptyStateGroups, listStateDiagrams, getStateDiagram, normaliseStateScope } from './stateDiagrams.js';
import { isRouteSurfaceType, ROUTE_SURFACE_SCOPES } from '../../shared/diagrams/routeSurfaceModel.js';

const BUILDERS = Object.freeze({
  erd: erdBuilder,
  class: classBuilder,
  infra: infraBuilder,
  module_graph: moduleGraphBuilder,
  import_neighbourhood: importNeighbourhoodBuilder,
  cochange: cochangeBuilder,
  package_tree: packageTreeBuilder,
  git_graph: gitGraphBuilder,
  test_map: testMapBuilder,
});

/** Reason shown when there is no open repo or no insight.db yet. */
export const NO_DATA_REASON = 'No analysed repository is open';

function group(type, available, reason, diagrams) {
  return {
    type,
    label: DIAGRAM_LABELS[type],
    kind: DIAGRAM_KIND[type],
    stage: TYPE_STAGES[type].at(-1),
    scopes: [...TYPE_SCOPES[type]],
    available,
    reason,
    diagrams,
  };
}

/** testGroups with every test type unavailable for `reason`. */
const emptyTestGroups = (reason) => TEST_DIAGRAM_TYPES.map((t) => group(t, false, reason, []));

/** testGroups for diagrams:list (STAPI-005). */
function listTestGroups(db, commitSha) {
  return TEST_DIAGRAM_TYPES.map((type) => {
    const reason = typeReason(db, commitSha, type);
    if (reason) return group(type, false, reason, []);
    return group(type, true, null, BUILDERS[type].cards(createDiagramContext(db, commitSha)));
  });
}

/** The list with every type unavailable for `reason` (main's fallback without a database). */
export function emptyDiagramList(commitSha, reason = NO_DATA_REASON) {
  return {
    commitSha,
    groups: DIAGRAM_TYPES.map((t) => group(t, false, reason, [])),
    callGroups: emptyCallGroups(reason),
    routes: [],
    testGroups: emptyTestGroups(reason),
    apiGroups: emptyApiGroups(reason),
    stateGroups: emptyStateGroups(reason),
    surfaceGroups: emptySurfaceGroups(reason),
  };
}

/** An unavailable model (main's fallback without a database); validates type and scope like getDiagram. */
export function unavailableDiagram(commitSha, type, scope, reason = NO_DATA_REASON) {
  requireType(type);
  if (isCallDiagramType(type)) return unavailableCallDiagram(commitSha, type, normaliseScope(type, scope), reason);
  if (isStateDiagramType(type)) return emptyStateDiagram(commitSha, normaliseScope(type, scope), reason);
  return emptyDiagram(type, commitSha, normaliseScope(type, scope), reason);
}

export function requireType(type) {
  if (
    typeof type !== 'string' ||
    !(
      DIAGRAM_TYPES.includes(type) ||
      CALL_DIAGRAM_TYPES.includes(type) ||
      isTestDiagramType(type) ||
      API_DIAGRAM_TYPES.includes(type) ||
      STATE_DIAGRAM_TYPES.includes(type) ||
      isRouteSurfaceType(type)
    )
  ) {
    throw new TypeError(`diagrams: unknown diagram type ${JSON.stringify(type)}`);
  }
}

function normalisePath(path, kind) {
  if (typeof path !== 'string') throw new TypeError(`diagrams: a ${kind} scope needs a path string`);
  let p = path.replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/^\/+/, '').replace(/\/+$/, '');
  if (p === '' && kind !== 'folder') throw new TypeError(`diagrams: a ${kind} scope needs a non-empty path ('.' is the root module)`);
  return p;
}

/**
 * Validates a scope for a type and returns it normalised:
 * { kind: 'repo', path: null } | { kind: 'module'|'folder'|'file'|'lockfile', path } |
 * { kind: 'range', path: null, from?, to? }. A missing scope takes the type's
 * default; types in SCOPE_REQUIRED have none.
 */
export function normaliseScope(type, scope) {
  if (isCallDiagramType(type)) return normaliseCallScope(type, scope);
  if (isStateDiagramType(type)) return normaliseStateScope(type, scope);
  const allowed = isApiDiagramType(type)
    ? API_TYPE_SCOPES[type]
    : isRouteSurfaceType(type)
      ? ROUTE_SURFACE_SCOPES
      : TYPE_SCOPES[type];
  if (scope === undefined || scope === null) {
    if (SCOPE_REQUIRED.has(type) || isApiDiagramType(type)) throw new TypeError(`diagrams: ${type} needs a scope (${allowed.join(', ')})`);
    return { kind: allowed[0], path: null };
  }
  if (typeof scope !== 'object' || Array.isArray(scope)) throw new TypeError('diagrams: scope must be an object');
  if (!allowed.includes(scope.kind)) {
    throw new TypeError(`diagrams: ${type} does not take a ${JSON.stringify(scope.kind)} scope (${allowed.join(', ')})`);
  }
  if (scope.kind === 'repo') return { kind: 'repo', path: null };
  if (scope.kind === 'range') {
    const out = { kind: 'range', path: null };
    for (const k of ['from', 'to']) {
      if (scope[k] === undefined || scope[k] === null) continue;
      if (typeof scope[k] !== 'string' || scope[k] === '') throw new TypeError(`diagrams: range ${k} must be a commit sha`);
      out[k] = scope[k];
    }
    return out;
  }
  return { kind: scope.kind, path: normalisePath(scope.path, scope.kind) };
}

function normaliseOptions(options) {
  if (options === undefined || options === null) return {};
  if (typeof options !== 'object' || Array.isArray(options)) throw new TypeError('diagrams: options must be an object');
  return options;
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function listDiagrams(db, commitSha) {
  let ctx = null;
  const groups = DIAGRAM_TYPES.map((type) => {
    const reason = typeReason(db, commitSha, type);
    if (reason) return group(type, false, reason, []);
    ctx ??= createDiagramContext(db, commitSha);
    return group(type, true, null, BUILDERS[type].cards(ctx));
  });
  return {
    commitSha,
    groups,
    ...listCallDiagrams(db, commitSha),
    testGroups: listTestGroups(db, commitSha),
    ...listApiDiagrams(db, commitSha),
    ...listStateDiagrams(db, commitSha),
    ...listSurfaceDiagrams(db, commitSha),
  };
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} type        one of DIAGRAM_TYPES, CALL_DIAGRAM_TYPES, TEST_DIAGRAM_TYPES, API_DIAGRAM_TYPES, STATE_DIAGRAM_TYPES or SURFACE_DIAGRAM_TYPES
 * @param {object|null} [scope]
 * @param {{limit?: number, hops?: number, commits?: number, includeTestOnly?: boolean}|null} [options]
 */
export function getDiagram(db, commitSha, type, scope = null, options = null) {
  requireType(type);
  const s = normaliseScope(type, scope);
  const opts = normaliseOptions(options);
  if (isCallDiagramType(type)) return getCallDiagram(db, commitSha, type, s, opts);
  if (isApiDiagramType(type)) return getApiDiagram(db, commitSha, type, s, opts);
  if (isStateDiagramType(type)) return getStateDiagram(db, commitSha, type, s, opts);
  if (isRouteSurfaceType(type)) return getSurfaceDiagram(db, commitSha, type, s, opts);
  const reason = typeReason(db, commitSha, type);
  if (reason) return emptyDiagram(type, commitSha, s, reason);
  const ctx = createDiagramContext(db, commitSha);
  const builder = BUILDERS[type];
  if (builder.build) return builder.build(ctx, s, opts);
  const parts = builder.collect(ctx, s, opts);
  return finishDiagram(
    { type, commitSha, title: parts.title, scope: s, source: parts.source },
    { elements: parts.elements, edges: parts.edges, limit: elementLimit(type, opts.limit), notes: parts.notes },
  );
}
