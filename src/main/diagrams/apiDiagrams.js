// diagrams:list / diagrams:get for the Epic 20 API types (STAPI-006, FR-141):
// module_api (src/shared/diagrams/moduleApiModel.js), served next to the
// Epic 17 types by diagramQueries.js.
//
// diagrams:list adds
//   apiGroups  [{ type, label, kind ('box'), stage, scopes, available, reason,
//              diagrams }], one per API_DIAGRAM_TYPES, unavailable until
//              Transform (metric_import_edge) has finished for the commit.
//              Module API cards: one per module with exported symbols,
//              { type, scope: { kind: 'module', path }, title ('Public API of
//              src/orders'), source (the module), counts: { symbols,
//              consumers } }.
// diagrams:get takes type 'module_api' with a module scope (required) and
// options.limit (boxes; the API box is always kept).
//
// The route surface (STAPI-008, FR-140, FR-142;
// src/shared/diagrams/routeSurfaceModel.js) is listed as
//   surfaceGroups  [{ type ('route_surface'), label, kind ('graph'), stage,
//                  scopes (['repo']), available, reason, diagrams }],
//                  unavailable until Transform (metric_route_doc) has
//                  finished. One card for the repo when it has routes or
//                  OpenAPI operations no route matches: { type, scope:
//                  { kind: 'repo', path: null }, title ('Route surface'),
//                  source (the frameworks), counts: { routes, prefixes,
//                  documented, undocumented, notFound } }.
// diagrams:get takes 'route_surface' with the repo scope (the default) and
// options.limit (nodes; prefix nodes are kept first).
import { emptyDiagram, finishDiagram, elementLimit } from '../../shared/diagrams/diagramModel.js';
import { API_DIAGRAM_TYPES, API_DIAGRAM_KIND, API_DIAGRAM_LABELS, API_TYPE_SCOPES } from '../../shared/diagrams/moduleApiModel.js';
import { createDiagramContext, stageReason } from './diagramContext.js';
import { moduleApiBuilder } from './builders/moduleApi.js';
import { SURFACE_DIAGRAM_TYPES, ROUTE_SURFACE_LABEL, ROUTE_SURFACE_SCOPES } from '../../shared/diagrams/routeSurfaceModel.js';
import { routeSurfaceBuilder } from './builders/routeSurface.js';

/** The stage the API types read from (metric_import_edge). */
export const API_STAGE = 'transform';

const BUILDERS = Object.freeze({ module_api: moduleApiBuilder, route_surface: routeSurfaceBuilder });

function apiGroup(type, available, reason, diagrams) {
  return {
    type,
    label: API_DIAGRAM_LABELS[type],
    kind: API_DIAGRAM_KIND[type],
    stage: API_STAGE,
    scopes: [...API_TYPE_SCOPES[type]],
    available,
    reason,
    diagrams,
  };
}

/** apiGroups with every API type unavailable for `reason`. */
export const emptyApiGroups = (reason) => API_DIAGRAM_TYPES.map((t) => apiGroup(t, false, reason, []));

/** { apiGroups } for diagrams:list. */
export function listApiDiagrams(db, commitSha) {
  const reason = stageReason(db, commitSha, API_STAGE);
  if (reason) return { apiGroups: emptyApiGroups(reason) };
  const ctx = createDiagramContext(db, commitSha);
  return { apiGroups: API_DIAGRAM_TYPES.map((t) => apiGroup(t, true, null, BUILDERS[t].cards(ctx))) };
}

/** One API diagram model; the scope must already be normalised. */
export function getApiDiagram(db, commitSha, type, scope, options) {
  const reason = stageReason(db, commitSha, API_STAGE);
  if (reason) return emptyDiagram(type, commitSha, scope, reason);
  const parts = BUILDERS[type].collect(createDiagramContext(db, commitSha), scope, options);
  return finishDiagram(
    { type, commitSha, title: parts.title, scope, source: parts.source },
    { elements: parts.elements, edges: parts.edges, limit: elementLimit(type, options.limit), notes: parts.notes },
  );
}

// --- route surface (STAPI-008) -------------------------------------------------------

function surfaceGroup(type, available, reason, diagrams) {
  return {
    type,
    label: ROUTE_SURFACE_LABEL,
    kind: 'graph',
    stage: API_STAGE,
    scopes: [...ROUTE_SURFACE_SCOPES],
    available,
    reason,
    diagrams,
  };
}

/** surfaceGroups with every surface type unavailable for `reason`. */
export const emptySurfaceGroups = (reason) => SURFACE_DIAGRAM_TYPES.map((t) => surfaceGroup(t, false, reason, []));

/** { surfaceGroups } for diagrams:list. */
export function listSurfaceDiagrams(db, commitSha) {
  const reason = stageReason(db, commitSha, API_STAGE);
  if (reason) return { surfaceGroups: emptySurfaceGroups(reason) };
  const ctx = createDiagramContext(db, commitSha);
  return { surfaceGroups: SURFACE_DIAGRAM_TYPES.map((t) => surfaceGroup(t, true, null, BUILDERS[t].cards(ctx))) };
}

/** One surface diagram model; the scope must already be normalised. */
export const getSurfaceDiagram = getApiDiagram;
