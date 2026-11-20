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
import { emptyDiagram, finishDiagram, elementLimit } from '../../shared/diagrams/diagramModel.js';
import { API_DIAGRAM_TYPES, API_DIAGRAM_KIND, API_DIAGRAM_LABELS, API_TYPE_SCOPES } from '../../shared/diagrams/moduleApiModel.js';
import { createDiagramContext, stageReason } from './diagramContext.js';
import { moduleApiBuilder } from './builders/moduleApi.js';

/** The stage the API types read from (metric_import_edge). */
export const API_STAGE = 'transform';

const BUILDERS = Object.freeze({ module_api: moduleApiBuilder });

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
