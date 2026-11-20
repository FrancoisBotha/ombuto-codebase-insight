// Route surface on the Diagrams screen (STAPI-008, epic 20 FR-140, FR-142).
// Pure helpers for DiagramsView and the graph renderer, reading the
// diagrams:list surfaceGroups (src/main/diagrams/apiDiagrams.js) and the
// route surface model (src/shared/diagrams/routeSurfaceModel.js):
//   routeSurfaceGroup  the gallery's Route surface group: the repo card
//                      ('6 routes · 3 undocumented · 3 not found'), or why it
//                      is unavailable; null when main sends no surfaceGroups
//   routeNodeStyle     how the graph renderer draws a node: a route with its
//                      method pill in the Epic 19 method colours
//                      (callDiagramViewModel.js methodPill), its path, handler
//                      and module, an amber UNDOCUMENTED tag, and the route
//                      scope its "flow" action opens; a declared-but-not-found
//                      operation dashed with a grey NOT FOUND tag; a prefix as
//                      a group node
//   ROUTE_TAG_STYLES   the two tags: amber (--om-warning) and grey
//                      (--om-text-muted)
//   pillWidth          the drawn width of a method pill
//   routeFlowScope     the request flow scope of a route node, or null
// Clicking a route opens its handler (node ref); the secondary "flow" action
// opens its Epic 19 request flow. Repo-derived text is returned as plain
// strings for Vue text interpolation.
import { methodPill, NO_ROUTES_NOTE } from './callDiagramViewModel.js';
import { cardKey } from './diagramGalleryModel.js';
import { ROUTE_SURFACE_TYPE, ROUTE_SURFACE_LABEL, ROUTE_TAG_TEXT, routeNodeSub } from '../../shared/diagrams/routeSurfaceModel.js';

/** The canvas tags: undocumented routes amber, declared-but-not-found operations grey. */
export const ROUTE_TAG_STYLES = Object.freeze({
  undocumented: Object.freeze({ text: ROUTE_TAG_TEXT.undocumented, tone: 'amber', fg: 'var(--om-warning)', label: 'Undocumented (no OpenAPI operation)' }),
  declared_not_found: Object.freeze({ text: ROUTE_TAG_TEXT.declared_not_found, tone: 'grey', fg: 'var(--om-text-muted)', label: 'Declared in OpenAPI, not found in code' }),
});

/** The legend under the canvas: the two tags. */
export const ROUTE_SURFACE_LEGEND = Object.freeze(
  Object.entries(ROUTE_TAG_STYLES).map(([doc, t]) => Object.freeze({ doc, text: t.text, fg: t.fg, label: t.label })),
);

/** What the view says about clicking. */
export const ROUTE_SURFACE_HINT = 'Click a route to open its handler · "flow" opens its request flow';

/** Width of a method pill drawn in 8px bold monospace. */
export const pillWidth = (text) => Math.round(String(text ?? '').length * 5.4 + 10);

const str = (v) => (v === null || v === undefined ? '' : String(v));
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const s = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The request flow scope of a route node (Epic 19 route scope), or null. */
export function routeFlowScope(node) {
  const sc = node?.kind === 'route' ? node.attrs?.routeScope : null;
  if (!sc || sc.kind !== 'route' || typeof sc.path !== 'string' || sc.path === '') return null;
  return { ...sc };
}

/**
 * How the graph renderer draws a route surface node:
 * { tone, badges, sub, dash, facts, stroke?, label?, pill, tag, flow }.
 */
export function routeNodeStyle(node) {
  const a = node?.attrs ?? {};
  if (node?.kind === 'prefix') {
    const facts = [s(n(a.routes), 'route')];
    if (n(a.undocumented) > 0) facts.push(`${n(a.undocumented)} undocumented`);
    if (n(a.notFound) > 0) facts.push(`${n(a.notFound)} declared in OpenAPI, not found`);
    return { tone: 'group', badges: [], sub: facts.join(' · '), dash: '', facts, pill: null, tag: null, flow: null };
  }
  const pill = methodPill(a.method);
  if (node?.kind === 'declared') {
    const facts = [`${pill.text} ${str(a.path)}`, 'declared in OpenAPI but no route matches it', `${str(a.openapiFile)}${Number.isInteger(a.line) ? `:${a.line}` : ''}`];
    if (a.operationId) facts.push(`operationId ${str(a.operationId)}`);
    facts.push('Click to open the spec');
    return {
      tone: 'external',
      badges: [],
      sub: routeNodeSub(node),
      dash: '4 3',
      facts,
      label: str(a.path),
      pill,
      tag: { doc: 'declared_not_found', ...ROUTE_TAG_STYLES.declared_not_found },
      flow: null,
    };
  }
  const undocumented = a.doc === 'undocumented';
  const facts = [`${pill.text} ${str(a.path)}`, `handler ${str(a.handler)}`, `module ${str(a.module)}`];
  if (a.framework) facts.push(str(a.framework));
  if (a.doc === 'documented') facts.push(`documented in ${str(a.openapiFile)}`);
  else if (undocumented) facts.push('undocumented: no OpenAPI operation matches it');
  facts.push(a.handlerResolved === false ? 'Click to open the route (inline handler)' : 'Click to open the handler');
  return {
    tone: 'default',
    badges: [],
    sub: routeNodeSub(node),
    dash: '',
    facts,
    ...(undocumented ? { stroke: ROUTE_TAG_STYLES.undocumented.fg } : {}),
    label: str(a.path),
    pill,
    tag: undocumented ? { doc: 'undocumented', ...ROUTE_TAG_STYLES.undocumented } : null,
    flow: routeFlowScope(node),
  };
}

/**
 * The gallery's Route surface group, or null when the list has no
 * surfaceGroups (main without STAPI-008).
 */
export function routeSurfaceGroup(list, selectedKey) {
  if (!Array.isArray(list?.surfaceGroups)) return null;
  const g = list.surfaceGroups.find((x) => x?.type === ROUTE_SURFACE_TYPE);
  const available = g ? g.available !== false : false;
  const reason = available ? null : str(g?.reason) || 'Not available yet';
  const cards = (available && Array.isArray(g.diagrams) ? g.diagrams : []).map((d) => {
    const scope = d.scope ?? { kind: 'repo', path: null };
    const key = cardKey(ROUTE_SURFACE_TYPE, scope);
    const c = d.counts ?? {};
    const counts = [s(n(c.routes), 'route')];
    if (n(c.undocumented) > 0) counts.push(`${n(c.undocumented)} undocumented`);
    if (n(c.notFound) > 0) counts.push(`${n(c.notFound)} not found`);
    return {
      key,
      type: ROUTE_SURFACE_TYPE,
      scope,
      title: str(d.title) || ROUTE_SURFACE_LABEL,
      typeLabel: ROUTE_SURFACE_LABEL,
      source: str(d.source),
      counts: counts.join(' · '),
      computed: 'Computed',
      icon: 'mdi-function-variant',
      thumb: 'mdi-sign-direction',
      selected: key === selectedKey,
    };
  });
  const note = !available ? reason : cards.length === 0 ? NO_ROUTES_NOTE : null;
  return { type: ROUTE_SURFACE_TYPE, label: str(g?.label) || ROUTE_SURFACE_LABEL, available, reason, note, cards };
}
