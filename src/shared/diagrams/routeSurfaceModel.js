// Route surface diagram type (STAPI-008, epic 20 FR-140, FR-142). Built in
// the main process by src/main/diagrams/builders/routeSurface.js from the
// Epic 19 routes (raw_route), their handlers (raw_symbol) and the OpenAPI
// match (metric_route_doc, raw_openapi_operation; STAPI-007); served by
// diagrams:list (surfaceGroups) and diagrams:get. Pure module, no I/O.
//
// Not in DIAGRAM_TYPES, like the other Epic 19 / 20 types: the Epic 17
// gallery groups stay as they are and diagrams:list carries this type as
// surfaceGroups. The model is an Epic 17 graph model (diagramModel.js, kind
// 'graph'), a route tree:
//   node 'prefix:<prefix>'   kind 'prefix': a path prefix (routePrefix), in
//                            prefix order; attrs routes, documented,
//                            undocumented, notFound
//   node 'route:<METHOD> <path>@<file>:<line>'   kind 'route': a detected
//                            route, label '<METHOD> <path>'; source the
//                            registration line; ref the handler
//                            ({ kind: 'function', path, line, name }: its
//                            definition when resolved, else the registration
//                            line, where an inline handler is); attrs method,
//                            path, handler, handlerResolved, handlerFile,
//                            handlerLine, module (Epic 06 moduleOf), file,
//                            line, framework, prefix, doc ('documented' |
//                            'undocumented', null when the repo has no
//                            OpenAPI file), openapiFile, routeScope (the
//                            Epic 19 route scope its request flow takes)
//   node 'declared:<METHOD> <path>@<spec>:<line>'   kind 'declared': an
//                            OpenAPI operation no route matches; source and
//                            ref ({ kind: 'file', path, line }) the spec line;
//                            attrs method, path, prefix, doc
//                            ('declared_not_found'), openapiFile, line,
//                            operationId
//   edge 'contains:<prefix id>-><node id>'   kind 'contains'
// Each prefix node is followed by its routes (path, method, file, line) and
// then its declared operations (path, method, file, line).
//
// Scope: { kind: 'repo', path: null } (the default and only one).

export const ROUTE_SURFACE_TYPE = 'route_surface';

/** Surface diagram types, in gallery order. */
export const SURFACE_DIAGRAM_TYPES = Object.freeze([ROUTE_SURFACE_TYPE]);

export const ROUTE_SURFACE_LABEL = 'Route surface';

/** Scope kinds the route surface accepts; the first is the default. */
export const ROUTE_SURFACE_SCOPES = Object.freeze(['repo']);

/** metric_route_doc statuses. */
export const ROUTE_DOC_STATUSES = Object.freeze(['documented', 'undocumented', 'declared_not_found']);

/** Tag text per documentation status; documented routes carry none. */
export const ROUTE_DOC_TAGS = Object.freeze({ undocumented: 'undocumented', declared_not_found: 'declared, not found' });

/**
 * HTTP method → tone, the Epic 19 method colours (renderer
 * callDiagramViewModel.js METHOD_TONES; a test keeps the two equal). Other
 * methods (OPTIONS, ALL, ...) are neutral.
 */
export const ROUTE_METHOD_TONES = Object.freeze({
  GET: 'blue',
  HEAD: 'blue',
  POST: 'green',
  PUT: 'orange',
  PATCH: 'yellow',
  DELETE: 'red',
});

/**
 * Light-theme colours of those tones for the exported Mermaid / PlantUML
 * (src/renderer/assets/ds/colors.css light values; orange has none there and
 * uses a matching pair).
 */
export const ROUTE_TONE_COLOURS = Object.freeze({
  blue: Object.freeze({ fill: '#e6f0ff', stroke: '#3451a3' }),
  green: Object.freeze({ fill: '#dcfce7', stroke: '#166534' }),
  orange: Object.freeze({ fill: '#ffedd5', stroke: '#9a3412' }),
  yellow: Object.freeze({ fill: '#fff3cd', stroke: '#856404' }),
  red: Object.freeze({ fill: '#fde8ea', stroke: '#7f1d1d' }),
  neutral: Object.freeze({ fill: '#e1e4e8', stroke: '#44546f' }),
});

/** Amber stroke of an undocumented route in the exports (the --om-warning light value's darker shade). */
export const UNDOCUMENTED_STROKE = '#b7791f';

export const isRouteSurfaceType = (type) => typeof type === 'string' && SURFACE_DIAGRAM_TYPES.includes(type);

/**
 * Edges between shown nodes in tree order: by the position of their source,
 * then of their target, in `ids` (a Map in node order).
 */
export function treeEdges(edges, ids) {
  const order = new Map([...ids.keys()].map((id, i) => [id, i]));
  return (Array.isArray(edges) ? edges : [])
    .filter((e) => e && order.has(e.from) && order.has(e.to))
    .sort((a, b) => order.get(a.from) - order.get(b.from) || order.get(a.to) - order.get(b.to));
}

/** The upper-case method word ('ANY' when empty). */
export const methodWord = (method) => String(method ?? '').trim().toUpperCase() || 'ANY';

/** The tone of a method. */
export const methodTone = (method) => ROUTE_METHOD_TONES[methodWord(method)] ?? 'neutral';

/** Leading segments that mount an API rather than name a resource: 'api', 'rest', versions ('v1', 'v2.1'). */
const MOUNT_SEGMENT = /^(api|rest|v\d+(\.\d+)*)$/i;
/** A path parameter or wildcard segment: ':id', '{id}', '<int:id>', '*'. */
const PARAM_SEGMENT = /^(:|\{|<|\*)/;

/**
 * The prefix a route is grouped under: its leading segments up to and
 * including the first one that names a resource, skipping mount segments
 * ('api', 'rest', a version) and stopping at a parameter.
 *   /orders/:id            → /orders
 *   /api/v1/orders/{id}    → /api/v1/orders
 *   /api/v1                → /api/v1
 *   /api/{version}/orders  → /api
 *   /, /:id                → /
 * Doubled and trailing slashes are ignored; letter case is kept.
 */
export function routePrefix(path) {
  const segments = String(path ?? '').split('?')[0].split('/').filter((s) => s !== '');
  const out = [];
  for (const s of segments) {
    if (PARAM_SEGMENT.test(s)) break;
    out.push(s);
    if (!MOUNT_SEGMENT.test(s)) break;
  }
  return `/${out.join('/')}`;
}

const text = (v) => (v === null || v === undefined ? '' : String(v));

/** Separator of the parts of a node's text (plain ASCII, so the generators need not escape it). */
const SEP = ' - ';

/**
 * The one-line text of a node for Mermaid / PlantUML: the prefix; a route as
 * 'METHOD path - handler - module[ - undocumented]'; a declared operation as
 * 'METHOD path - declared, not found - spec file'.
 */
export function routeNodeText(n) {
  const a = n?.attrs ?? {};
  if (n?.kind === 'prefix') return text(n.label);
  const head = `${methodWord(a.method)} ${text(a.path)}`;
  if (n?.kind === 'declared') return [head, ROUTE_DOC_TAGS.declared_not_found, text(a.openapiFile)].filter(Boolean).join(SEP);
  const parts = [head, text(a.handler), text(a.module)];
  if (a.doc === 'undocumented') parts.push(ROUTE_DOC_TAGS.undocumented);
  return parts.filter(Boolean).join(SEP);
}

/** Canvas tag text per documentation status (drawn in the node's second line). */
export const ROUTE_TAG_TEXT = Object.freeze({ undocumented: 'UNDOCUMENTED', declared_not_found: 'NOT FOUND' });

/** The second line of a route / declared node on the canvas: 'handler · module', or the spec file. */
export function routeNodeSub(n) {
  const a = n?.attrs ?? {};
  if (n?.kind === 'declared') return text(a.openapiFile);
  if (n?.kind !== 'route') return '';
  return [text(a.handler), text(a.module)].filter(Boolean).join(' · ');
}

/**
 * Characters the canvas layout sizes a node for: the label, or for a route /
 * declared node its 9px second line (tag, handler and module, the 'flow'
 * action) when that is wider, in 11px label characters.
 */
export function routeNodeChars(n) {
  const labelChars = text(n?.label ?? n?.id).length;
  if (n?.kind !== 'route' && n?.kind !== 'declared') return labelChars;
  const tag = ROUTE_TAG_TEXT[n.attrs?.doc];
  const line2 = routeNodeSub(n).length + (tag ? tag.length + 1 : 0) + (n.kind === 'route' ? 8 : 0);
  return Math.max(labelChars + 1, Math.ceil(line2 * 0.8));
}
