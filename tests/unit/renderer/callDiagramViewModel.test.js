// CALLG-008 (epic 19 FR-131, FR-132, FR-134): the pure renderer models behind
// the call graph diagram, the gallery's Request flows group and the Generate
// options: method pills in the Dependencies tone colours, edge styles by
// resolution kind, the footer (unresolved share, depth / cap message) and the
// call graph / request flow requests.
import { describe, it, expect } from 'vitest';
import {
  methodPill, requestFlowGroup, callGenerateOptions, routeChoices, callGenerateRequest, callFooterNotes,
  CALL_EDGE_LEGEND, CALL_EDGE_DASH, functionPathSuggestions, functionNameSuggestions,
} from '../../../src/renderer/lib/callDiagramViewModel.js';
import { buildGraphView, nodeTarget } from '../../../src/renderer/lib/graphDiagramModel.js';
import { cardKey } from '../../../src/renderer/lib/diagramGalleryModel.js';
import { exportMenu } from '../../../src/shared/diagrams/diagramExport.js';
import { exportSource } from '../../../src/shared/diagrams/aiMarker.js';
import { callGraphModel, requestFlowModel, callList, ROUTES } from '../../fixtures/diagrams/callModels.js';

/** A trivial layout: every node in a row, every edge a straight line. */
function layoutOf(model) {
  const nodes = {};
  model.nodes.forEach((n, i) => { nodes[n.id] = { x: i * 200, y: 0, width: 160, height: 36 }; });
  const edges = {};
  for (const e of model.edges) edges[e.id] = { points: [{ x: nodes[e.from].x, y: 18 }, { x: nodes[e.to].x, y: 18 }] };
  return { kind: 'graph', width: model.nodes.length * 200, height: 36, nodes, edges };
}

describe('method pills', () => {
  it('uses the Dependencies screen tone colours per HTTP method', () => {
    expect(methodPill('GET')).toMatchObject({ text: 'GET', tone: 'blue', bg: 'var(--om-tone-blue-bg)', fg: 'var(--om-tone-blue-fg)' });
    expect(methodPill('post').tone).toBe('green');
    expect(methodPill('PUT').tone).toBe('orange');
    expect(methodPill('PATCH').tone).toBe('yellow');
    expect(methodPill('DELETE').tone).toBe('red');
    expect(methodPill('OPTIONS')).toMatchObject({ text: 'OPTIONS', tone: 'neutral', bg: 'var(--om-tone-neutral-bg)' });
  });
});

describe('Request flows gallery group', () => {
  it('lists every route with method, path and framework', () => {
    const g = requestFlowGroup(callList(), null);
    expect(g.label).toBe('Request flows');
    expect(g.available).toBe(true);
    expect(g.cards.map((c) => `${c.method.text} ${c.path} ${c.framework}`)).toEqual([
      'DELETE /orders/:id express', 'GET /orders express', 'POST /orders express', 'PUT /users/{id} fastapi',
    ]);
    expect(g.cards[1]).toMatchObject({ type: 'request_flow', source: 'src/orders/routes.ts', route: true });
    expect(g.cards[1].method.tone).toBe('blue');
  });

  it('gives each route its own card key, even in the same file', () => {
    const g = requestFlowGroup(callList(), null);
    expect(new Set(g.cards.map((c) => c.key)).size).toBe(g.cards.length);
    const key = cardKey('request_flow', ROUTES[2].scope);
    expect(requestFlowGroup(callList(), key).cards.filter((c) => c.selected).map((c) => c.path)).toEqual(['/orders']);
  });

  it('says why when unavailable, and what it needs when there are no routes', () => {
    const off = requestFlowGroup(callList({ callAvailable: false }), null);
    expect(off).toMatchObject({ available: false, note: 'Waiting for "Transform" to finish', cards: [] });
    const none = requestFlowGroup(callList({ routes: [] }), null);
    expect(none.cards).toEqual([]);
    expect(none.note).toMatch(/No HTTP routes/);
  });

  it('is absent when the list has no call groups', () => {
    expect(requestFlowGroup({ groups: [] }, null)).toBeNull();
    expect(requestFlowGroup(null, null)).toBeNull();
  });
});

describe('Generate options', () => {
  it('offers call graph and request flow with their availability', () => {
    expect(callGenerateOptions(callList()).map((o) => [o.type, o.label, o.available, o.pick])).toEqual([
      ['call_graph', 'Call graph', true, 'function'],
      ['request_flow', 'Request flow', true, 'route'],
    ]);
    const off = callGenerateOptions(callList({ callAvailable: false }));
    expect(off.every((o) => !o.available && o.reason === 'Waiting for "Transform" to finish')).toBe(true);
    expect(callGenerateOptions(callList({ routes: [] }))[1]).toMatchObject({ available: false, reason: expect.stringMatching(/No HTTP routes/) });
    expect(callGenerateOptions(null).every((o) => !o.available)).toBe(true);
  });

  it('lists routes to pick from', () => {
    const r = routeChoices(callList());
    expect(r.map((x) => x.label)).toEqual(['DELETE /orders/:id · express', 'GET /orders · express', 'POST /orders · express', 'PUT /users/{id} · fastapi']);
  });

  it('builds a function scope for a call graph and a route scope for a request flow', () => {
    expect(callGenerateRequest({ type: 'call_graph', path: './src\\a.ts ', name: ' run ' })).toEqual({
      ok: true, type: 'call_graph', scope: { kind: 'function', path: 'src/a.ts', name: 'run' }, error: null,
    });
    expect(callGenerateRequest({ type: 'call_graph', path: '', name: 'run' })).toMatchObject({ ok: false, error: 'Enter the file path' });
    expect(callGenerateRequest({ type: 'call_graph', path: 'src/a.ts', name: '' })).toMatchObject({ ok: false, error: 'Enter the function name' });
    const route = routeChoices(callList())[2];
    expect(callGenerateRequest({ type: 'request_flow', route })).toEqual({ ok: true, type: 'request_flow', scope: ROUTES[2].scope, error: null });
    expect(callGenerateRequest({ type: 'request_flow', route: null })).toMatchObject({ ok: false, error: 'Pick a route' });
  });

  it('suggests files and function names from the routes and the open file', () => {
    expect(functionPathSuggestions(callList(), 'src/x.ts')).toEqual(['app/users.py', 'src/orders/routes.ts', 'src/x.ts']);
    expect(functionNameSuggestions(callList(), 'src/orders/routes.ts')).toEqual(['createOrder', 'deleteOrder', 'listOrders']);
  });
});

describe('call graph edge styling', () => {
  it('draws exact / import solid, typed receiver dashed and name only dotted', () => {
    const m = callGraphModel();
    const v = buildGraphView(m, layoutOf(m));
    const by = (res) => v.edges.find((e) => e.resolution === res);
    expect(by('exact').dash).toBe(CALL_EDGE_DASH.solid);
    expect(by('import').dash).toBe(CALL_EDGE_DASH.solid);
    expect(by('typed_receiver').dash).toBe(CALL_EDGE_DASH.dashed);
    expect(by('name_only').dash).toBe(CALL_EDGE_DASH.dotted);
    expect(CALL_EDGE_DASH.solid).toBe('');
    expect(CALL_EDGE_DASH.dashed).not.toBe(CALL_EDGE_DASH.dotted);
    expect(by('exact').source).toEqual({ path: 'src/orders/service.ts', line: 11 });
    expect(by('typed_receiver').title).toMatch(/typed receiver/);
  });

  it('draws external packages as grey leaf nodes and the focus in mint', () => {
    const m = callGraphModel({ external: true });
    const v = buildGraphView(m, layoutOf(m));
    expect(v.nodes.find((n) => n.id === 'ext:express')).toMatchObject({ tone: 'external', stroke: 'var(--om-gray-500)', clickable: false });
    expect(v.nodes.find((n) => n.id.includes('OrderService.create')).tone).toBe('focus');
    expect(v.edges.find((e) => e.resolution === 'external').dash).toBe(CALL_EDGE_DASH.dotted);
  });

  it('has a legend for every style', () => {
    expect(CALL_EDGE_LEGEND.map((l) => l.style)).toEqual(['solid', 'dashed', 'dotted']);
    expect(CALL_EDGE_LEGEND.map((l) => l.label)).toEqual(['Exact or import', 'Typed receiver', 'Name only']);
  });

  it('opens a function node at its first line', () => {
    expect(nodeTarget(callGraphModel().nodes[0])).toMatchObject({ kind: 'function', path: 'src/orders/service.ts', line: 10 });
  });
});

describe('footer', () => {
  it('shows the unresolved share and depth of a call graph', () => {
    expect(callFooterNotes(callGraphModel({ depth: 2 }), { depth: 2 })).toEqual(['12 of 87 calls unresolved', 'depth 2']);
  });

  it('shows the unresolved share even when nothing is unresolved', () => {
    const m = callGraphModel();
    m.completeness.notes = [{ key: 'depth', count: 1, label: 'depth 1' }];
    m.nodes.forEach((n) => { n.attrs.unresolvedCount = 0; });
    expect(callFooterNotes(m, { depth: 1 })).toEqual(['0 of 13 calls unresolved', 'depth 1']);
  });

  it('shows the depth / cap message of a capped request flow', () => {
    expect(callFooterNotes(requestFlowModel({ capped: true }), { depth: 3 })).toEqual(['depth 3 · 40 messages (cap)', '3 of 20 calls unresolved']);
    expect(callFooterNotes(requestFlowModel(), { depth: 3 })).toEqual(['3 of 20 calls unresolved']);
  });
});

describe('exports', () => {
  it('exports both diagrams like any Epic 17 diagram', () => {
    for (const m of [callGraphModel(), requestFlowModel()]) {
      expect(exportMenu(m.type, {}).every((x) => !x.disabled)).toBe(true);
      expect(exportSource(m, 'mermaid')).toMatch(/\S/);
      expect(exportSource(m, 'plantuml')).toMatch(/@startuml/);
    }
  });
});
