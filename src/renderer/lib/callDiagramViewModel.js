// Call graph and request flow on the Diagrams screen (CALLG-008, epic 19
// FR-131, FR-132, FR-134). Pure helpers for DiagramsView and
// GenerateDiagramDialog, reading the diagrams:list callGroups and routes
// (src/main/diagrams/callDiagrams.js):
//   methodPill            an HTTP method pill in the Dependencies screen's tone
//                         colours (--om-tone-<tone>-bg / -fg)
//   requestFlowGroup      the gallery's Request flows group: one card per
//                         detected route (method pill, path, framework)
//   CALL_EDGE_DASH,       call graph edge dashes per resolution style (solid
//   CALL_EDGE_LEGEND      for exact / import, dashed for typed receiver,
//                         dotted for name only) and the canvas legend
//   callFooterNotes       the footer: the unresolved share and depth of a call
//                         graph; 'depth 3 · 40 messages (cap)' for a capped
//                         request flow
//   callGenerateOptions,  "+ Generate diagram": call graph (pick a function)
//   routeChoices,         and request flow (pick a route), and the scope main
//   callGenerateRequest   is asked for (validated again in main)
// Repo-derived text is returned as plain strings for Vue text interpolation.
import { CALL_DIAGRAM_TYPES, CALL_DIAGRAM_LABELS, callGraphDepth, DEFAULT_REQUEST_FLOW_DEPTH } from '../../shared/diagrams/callDiagramModel.js';
import { cardKey } from './diagramGalleryModel.js';
import { completenessNotes } from './boxDiagramModel.js';

/** HTTP method → Dependencies tone (OmBadge tones: blue, green, orange, yellow, red, neutral). */
export const METHOD_TONES = Object.freeze({
  GET: 'blue',
  HEAD: 'blue',
  POST: 'green',
  PUT: 'orange',
  PATCH: 'yellow',
  DELETE: 'red',
});

/** A method pill: { text, tone, bg, fg }. */
export function methodPill(method) {
  const text = String(method ?? '').trim().toUpperCase() || 'ANY';
  const tone = METHOD_TONES[text] ?? 'neutral';
  return { text, tone, bg: `var(--om-tone-${tone}-bg)`, fg: `var(--om-tone-${tone}-fg)` };
}

/** SVG stroke-dasharray per call edge style (callDiagramModel.js CALL_EDGE_STYLES). */
export const CALL_EDGE_DASH = Object.freeze({ solid: '', dashed: '6 4', dotted: '1.5 3' });

/** Readable resolution kinds, for edge tooltips. */
export const RESOLUTION_LABELS = Object.freeze({
  exact: 'exact',
  import: 'through an import',
  typed_receiver: 'typed receiver',
  name_only: 'name only',
  external: 'external package',
  callback: 'framework callback (weak)',
  lifecycle: 'model lifecycle (weak)',
});

/** The call graph legend: one entry per edge style. */
export const CALL_EDGE_LEGEND = Object.freeze([
  Object.freeze({ style: 'solid', label: 'Exact or import', dash: CALL_EDGE_DASH.solid }),
  Object.freeze({ style: 'dashed', label: 'Typed receiver', dash: CALL_EDGE_DASH.dashed }),
  Object.freeze({ style: 'dotted', label: 'Name only', dash: CALL_EDGE_DASH.dotted }),
]);

/** Call graph depth choices. */
export const CALL_DEPTH_CHOICES = Object.freeze([1, 2, 3]);

export const REQUEST_FLOWS_LABEL = 'Request flows';
export const NO_ROUTES_NOTE = 'No HTTP routes detected (Express, Fastify, NestJS, Spring, ASP.NET Core, FastAPI or Flask).';
const NO_LIST_REASON = 'No analysed repository is open';

const callGroupsOf = (list) => (Array.isArray(list?.callGroups) ? list.callGroups : null);
const routesOf = (list) => (Array.isArray(list?.routes) ? list.routes : []);
const str = (v) => (v === null || v === undefined ? '' : String(v));

/**
 * The gallery's Request flows group, or null when the list has no call
 * groups (main without Epic 19). Cards carry the method pill, path and
 * framework; `route: true` marks them for the route card layout.
 */
export function requestFlowGroup(list, selectedKey) {
  const groups = callGroupsOf(list);
  if (!groups) return null;
  const g = groups.find((x) => x?.type === 'request_flow');
  const available = g ? g.available !== false : false;
  const reason = available ? null : str(g?.reason) || 'Not available yet';
  const cards = (available && Array.isArray(g.diagrams) ? g.diagrams : []).map((d) => {
    const scope = d.scope ?? null;
    const key = cardKey('request_flow', scope);
    const method = methodPill(scope?.method);
    const path = str(scope?.route);
    const framework = str(d.counts?.framework);
    return {
      key,
      type: 'request_flow',
      scope,
      title: str(d.title) || `${method.text} ${path}`,
      typeLabel: CALL_DIAGRAM_LABELS.request_flow,
      source: str(d.source),
      counts: framework,
      computed: 'Computed',
      icon: 'mdi-function-variant',
      thumb: 'mdi-transit-connection-variant',
      selected: key === selectedKey,
      route: true,
      method,
      path,
      framework,
    };
  });
  const note = !available ? reason : cards.length === 0 ? NO_ROUTES_NOTE : null;
  return { type: 'request_flow', label: REQUEST_FLOWS_LABEL, available, reason: available ? null : reason, note, cards };
}

/**
 * The "+ Generate diagram" call options: call graph (pick a function) and
 * request flow (pick a route), each with whether it can be generated now.
 * @returns {Array<{type: string, label: string, available: boolean, reason: string|null, pick: 'function'|'route'}>}
 */
export function callGenerateOptions(list) {
  const groups = callGroupsOf(list) ?? [];
  const hasRoutes = routesOf(list).length > 0;
  return CALL_DIAGRAM_TYPES.map((type) => {
    const g = groups.find((x) => x?.type === type);
    let reason = g ? (g.available === false ? str(g.reason) || 'Not available yet' : null) : NO_LIST_REASON;
    if (!reason && type === 'request_flow' && !hasRoutes) reason = NO_ROUTES_NOTE;
    return { type, label: CALL_DIAGRAM_LABELS[type], available: reason === null, reason, pick: type === 'call_graph' ? 'function' : 'route' };
  });
}

/** Routes to pick from: { value, label ('GET /orders · express'), scope, ... }. */
export function routeChoices(list) {
  return routesOf(list).map((r, i) => ({
    value: String(i),
    label: `${methodPill(r.method).text} ${str(r.path)} · ${str(r.framework)}`,
    method: methodPill(r.method).text,
    path: str(r.path),
    framework: str(r.framework),
    file: str(r.file),
    scope: r.scope ? { ...r.scope } : { kind: 'route', path: str(r.file), method: methodPill(r.method).text, route: str(r.path) },
  }));
}

function normalisePath(path) {
  let p = String(path ?? '').trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * The diagram to open for the dialog's call choices.
 * @param {{type: string, path?: string, name?: string, route?: {scope: object}|null}} choice
 * @returns {{ok: boolean, type: string, scope: object|null, error: string|null}}
 */
export function callGenerateRequest({ type, path, name, route } = {}) {
  const fail = (error) => ({ ok: false, type, scope: null, error });
  if (type === 'call_graph') {
    const p = normalisePath(path);
    if (p === '') return fail('Enter the file path');
    const n = String(name ?? '').trim();
    if (n === '') return fail('Enter the function name');
    return { ok: true, type, scope: { kind: 'function', path: p, name: n }, error: null };
  }
  if (type === 'request_flow') {
    if (!route?.scope) return fail('Pick a route');
    return { ok: true, type, scope: { ...route.scope }, error: null };
  }
  return fail('Pick a diagram type');
}

/** File paths for the call graph's file field: route files and the file open on Files. */
export function functionPathSuggestions(list, currentFile = null) {
  const out = new Set(routesOf(list).map((r) => str(r.file)).filter(Boolean));
  if (typeof currentFile === 'string' && currentFile !== '') out.add(currentFile);
  return [...out].sort();
}

/** Function names for the call graph's name field: the route handlers in `path`. */
export function functionNameSuggestions(list, path) {
  const p = normalisePath(path);
  const out = new Set(routesOf(list).filter((r) => str(r.file) === p).map((r) => str(r.handler)).filter(Boolean));
  return [...out].sort();
}

const noteLabel = (n) => (n && n.label !== null && n.label !== undefined ? String(n.label) : '');

/**
 * The canvas footer of a call diagram. Call graph: the unresolved share
 * (computed from the shown functions when the model leaves it out because it
 * is 0) then the other notes. Request flow: 'depth D · N messages (cap)' in
 * place of the cap note when the cap bit, then the other notes ('Complete ·
 * N messages' when there are none). Other models:
 * completenessNotes.
 * @param {object} model
 * @param {{depth?: number}} [opts]  the depth the diagram was requested with
 */
export function callFooterNotes(model, { depth } = {}) {
  const notes = Array.isArray(model?.completeness?.notes) ? model.completeness.notes : [];
  if (model?.type === 'call_graph') {
    const out = notes.map(noteLabel).filter(Boolean);
    if (!notes.some((n) => n?.key === 'calls_unresolved')) {
      let calls = 0;
      let unresolved = 0;
      for (const n of Array.isArray(model.nodes) ? model.nodes : []) {
        if (n?.attrs?.external) continue;
        calls += Number(n?.attrs?.callCount) || 0;
        unresolved += Number(n?.attrs?.unresolvedCount) || 0;
      }
      out.unshift(`${unresolved} of ${calls} calls unresolved`);
    }
    if (!notes.some((n) => n?.key === 'depth')) out.push(`depth ${callGraphDepth(depth)}`);
    return out;
  }
  if (model?.type === 'request_flow') {
    const c = model.completeness ?? {};
    const out = notes.filter((n) => n?.key !== 'cap').map(noteLabel).filter(Boolean);
    if (c.truncated === true) {
      const d = Number.isInteger(depth) ? depth : DEFAULT_REQUEST_FLOW_DEPTH;
      out.unshift(`depth ${d} · ${Number(c.shown) || 0} messages (cap)`);
    }
    const shown = Number(c.shown) || 0;
    return out.length > 0 ? out : [`Complete · ${shown} ${shown === 1 ? 'message' : 'messages'}`];
  }
  return completenessNotes(model);
}
