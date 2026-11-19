// AIDIAG-006 (epic 18 FR-121, FR-122, FR-124..FR-127, NFR-036): the pure view
// model behind the Diagrams gallery's AI-assisted cards, notice strip,
// "+ Generate diagram" AI options, generation progress and the Annotate panel.
import { describe, it, expect } from 'vitest';
import {
  AI_GENERATE_KINDS, aiGenerateOptions, aiGenerateRequest, aiCardKey, aiGalleryGroup, aiNotice,
  startAiRun, applyAiEvent, aiResultToModel, annotationView, aiCitationChips, aiErrorView,
} from '../../../src/renderer/lib/aiDiagramModel.js';
import { buildGraphView } from '../../../src/renderer/lib/graphDiagramModel.js';
import { exportSource } from '../../../src/shared/diagrams/aiMarker.js';

const HOSTILE = '<img src=x onerror="alert(1)">';

const aiGroups = (over = {}) => [
  { kind: 'sequence', label: 'Sequence diagram', ai: true, available: false, code: 'no_call_paths', reason: 'Sequence diagrams need call paths (Epic 19).' },
  { kind: 'c4', label: 'C4 · Containers', ai: true, available: true, code: null, reason: null },
  { kind: 'domain', label: 'Domain map', ai: true, available: true, code: null, reason: null },
  { kind: 'annotation', label: 'Annotation', ai: true, available: true, code: null, reason: null },
  { kind: 'question', label: 'Diagram from a question', ai: true, available: true, code: null, reason: null },
].map((g) => ({ ...g, ...(over[g.kind] ?? {}) }));

const listWith = (over) => ({ commitSha: 'c0ffee12', groups: [], aiGroups: aiGroups(over) });

const domainSkeleton = {
  kind: 'domain',
  scopeRef: '',
  elements: [
    { id: 'module:src/auth', kind: 'module', label: 'src/auth', path: 'src/auth/index.js', startLine: 1, endLine: 10 },
    { id: 'module:src/billing', kind: 'module', label: 'src/billing', path: 'src/billing/index.js', startLine: 1, endLine: 8 },
    { id: 'module:src/orders', kind: 'module', label: 'src/orders', path: 'src/orders/index.js', startLine: 1, endLine: 8 },
  ],
  edges: [
    { id: 'imports:module:src/orders->module:src/billing', from: 'module:src/orders', to: 'module:src/billing', kind: 'import', path: 'src/orders/index.js', startLine: 2, endLine: 2 },
    { id: 'imports:module:src/billing->module:src/auth', from: 'module:src/billing', to: 'module:src/auth', kind: 'import', path: 'src/billing/index.js', startLine: 1, endLine: 1 },
  ],
};
const domainResult = (over = {}) => ({
  id: 7, kind: 'domain', scopeRef: '', question: null, commitSha: 'c0ffee1234567890', provider: 'embedded', model: 'qwen2.5-coder-3b-instruct-q4_k_m',
  createdAt: 1763600000,
  diagram: {
    title: 'Domain map',
    domains: [
      { id: 'commerce', name: 'Commerce', description: 'Orders and invoices', members: ['module:src/orders', 'module:src/billing'] },
      { id: 'identity', name: 'Identity', description: 'Sign-in', members: ['module:src/auth'] },
    ],
  },
  dropped: 0, citations: [], skeleton: domainSkeleton, skeletonSha256: 'abc', guard: { guarded: false, guardLogId: null, action: null, findingCount: 0 }, outOfDate: false,
  ...over,
});

describe('AI generate options (criterion 3)', () => {
  it('offers sequence, domain map and question, disabled with the reason when unavailable', () => {
    expect(AI_GENERATE_KINDS).toEqual(['sequence', 'domain', 'question']);
    const opts = aiGenerateOptions(listWith());
    expect(opts.map((o) => o.kind)).toEqual(['sequence', 'domain', 'question']);
    expect(opts[0]).toMatchObject({ available: false, reason: 'Sequence diagrams need call paths (Epic 19).' });
    expect(opts[1]).toMatchObject({ available: true, reason: null, label: 'Domain map' });
    expect(opts[2]).toMatchObject({ available: true, needs: 'question' });
  });

  it('without the AI groups every AI type is unavailable with a reason', () => {
    const opts = aiGenerateOptions({ groups: [] });
    expect(opts.every((o) => o.available === false && typeof o.reason === 'string' && o.reason !== '')).toBe(true);
  });

  it('builds the request: a route or function for sequence, a question for question, a folder for domain', () => {
    expect(aiGenerateRequest({ kind: 'sequence', target: '' })).toMatchObject({ ok: false });
    expect(aiGenerateRequest({ kind: 'sequence', target: 'POST /orders' })).toMatchObject({ ok: true, kind: 'sequence', scopeRef: 'route:POST /orders' });
    expect(aiGenerateRequest({ kind: 'sequence', target: 'src/a.js#run' })).toMatchObject({ ok: true, scopeRef: 'function:src/a.js#run' });
    expect(aiGenerateRequest({ kind: 'sequence', target: 'route:GET /x' })).toMatchObject({ ok: true, scopeRef: 'route:GET /x' });
    expect(aiGenerateRequest({ kind: 'question', question: '   ' })).toMatchObject({ ok: false });
    expect(aiGenerateRequest({ kind: 'question', question: ' How is an order invoiced? ' })).toMatchObject({ ok: true, scopeRef: '', question: 'How is an order invoiced?' });
    expect(aiGenerateRequest({ kind: 'domain', target: './src/' })).toMatchObject({ ok: true, scopeRef: 'src', question: null });
    expect(aiGenerateRequest({ kind: 'domain' })).toMatchObject({ ok: true, scopeRef: '' });
  });
});

describe('AI gallery cards (criterion 1)', () => {
  it('lists the repo domain map and recent AI diagrams as AI-assisted cards with the sparkle icon', () => {
    const recent = [{ kind: 'question', scopeRef: '', question: 'How is an order invoiced?' }];
    const g = aiGalleryGroup(listWith(), recent, aiCardKey('domain', ''));
    expect(g.ai).toBe(true);
    expect(g.cards.map((c) => c.aiKind)).toEqual(['domain', 'question']);
    for (const c of g.cards) {
      expect(c.ai).toBe(true);
      expect(c.computed).toBe('AI-assisted');
      expect(c.icon).toBe('mdi-creation');
    }
    expect(g.cards[0].selected).toBe(true);
    expect(g.cards[1].title).toBe('How is an order invoiced?');
  });

  it('is null without AI groups and says why when nothing can be generated', () => {
    expect(aiGalleryGroup({ groups: [] }, [], null)).toBeNull();
    const off = aiGalleryGroup(listWith({ domain: { available: false, reason: 'No AI provider is set up.' }, question: { available: false, reason: 'No AI provider is set up.' } }), [], null);
    expect(off.cards).toEqual([]);
    expect(off.note).toMatch(/No AI provider/);
  });
});

describe('notice strip (criterion 2)', () => {
  it('names the model and adds dropped and out-of-date when they apply', () => {
    const n = aiNotice(domainResult());
    expect(n.text).toBe('Structure traced from code; labels and grouping written by Qwen2.5-Coder 3B. Check against source before sharing.');
    expect(n.dropped).toBeNull();
    expect(n.outOfDate).toBe(false);
    const m = aiNotice(domainResult({ dropped: 3, outOfDate: true, model: 'llama3.2' }));
    expect(m.text).toContain('written by llama3.2.');
    expect(m.dropped).toBe('3 items dropped by validation');
    expect(m.outOfDate).toBe(true);
    expect(aiNotice(domainResult({ dropped: 1 })).dropped).toBe('1 item dropped by validation');
  });
});

describe('progress (criterion 4)', () => {
  it('shows the graph steps like Ask thinking steps', () => {
    let run = startAiRun({ kind: 'domain', scopeRef: '', question: null });
    expect(run).toMatchObject({ status: 'starting', steps: [] });
    run = applyAiEvent(run, { requestId: 'r1', type: 'node', step: 'building_skeleton', attempt: 1 });
    run = applyAiEvent(run, { requestId: 'r1', type: 'node', step: 'retrieving', attempt: 1 });
    run = applyAiEvent(run, { requestId: 'r1', type: 'token', token: '{', attempt: 1 });
    run = applyAiEvent(run, { requestId: 'r1', type: 'node', step: 'generating', attempt: 1 });
    expect(run.status).toBe('running');
    expect(run.steps.map((s) => [s.step, s.state])).toEqual([['building_skeleton', 'done'], ['retrieving', 'done'], ['generating', 'active']]);
    expect(run.steps[0].label).toBe('Building the skeleton from the code');
    run = applyAiEvent(run, { requestId: 'r1', type: 'done', result: domainResult() });
    expect(run.status).toBe('done');
    expect(run.steps.every((s) => s.state === 'done')).toBe(true);
  });

  it('ends cancelled, failed or unavailable with the reason', () => {
    const run = applyAiEvent(startAiRun({ kind: 'domain', scopeRef: '' }), { requestId: 'r1', type: 'node', step: 'generating' });
    expect(applyAiEvent(run, { requestId: 'r1', type: 'cancelled' }).status).toBe('cancelled');
    expect(applyAiEvent(run, { requestId: 'r1', type: 'error', error: { code: 'invalid_json', message: 'Bad JSON twice' } })).toMatchObject({ status: 'error', error: { code: 'invalid_json', message: 'Bad JSON twice' } });
    expect(applyAiEvent(run, { requestId: 'r1', type: 'unavailable', reason: 'No call path' })).toMatchObject({ status: 'unavailable', reason: 'No call path' });
  });

  it('describes a guard block as in Ask', () => {
    expect(aiErrorView({ code: 'guard_blocked', message: 'A secret was found' })).toMatchObject({ kind: 'blocked', title: 'Blocked by the outbound guard.', message: 'A secret was found' });
    expect(aiErrorView({ code: 'invalid_json', message: 'x' }).kind).toBe('generic');
  });
});

describe('AI result → Epic 17 graph model (criterion 8)', () => {
  it('draws a domain map as domains with the import edges between them', () => {
    const m = aiResultToModel(domainResult());
    expect(m).toMatchObject({ kind: 'graph', available: true, aiKind: 'domain', title: 'Domain map' });
    expect(m.aiAssisted).toEqual({ provider: 'On-device', model: 'Qwen2.5-Coder 3B', commit: 'c0ffee1234567890' });
    expect(m.nodes.map((n) => n.label)).toEqual(['Commerce', 'Identity']);
    expect(m.edges).toHaveLength(1);
    expect(m.edges[0]).toMatchObject({ from: m.nodes[0].id, to: m.nodes[1].id });
    // the Epic 17 generators and the graph renderer take it as it is
    expect(exportSource(m, 'mermaid')).toMatch(/^---\n# AI-assisted diagram/);
    const view = buildGraphView(m, { width: 400, height: 200, nodes: Object.fromEntries(m.nodes.map((n, i) => [n.id, { x: i * 200, y: 0, width: 160, height: 36 }])), edges: { [m.edges[0].id]: { points: [{ x: 160, y: 18 }, { x: 200, y: 18 }] } } });
    expect(view.nodes).toHaveLength(2);
    expect(view.nodes[0].title).toContain('Orders and invoices');
  });

  it('draws a sequence as participants and numbered, labelled messages', () => {
    const r = {
      ...domainResult(), kind: 'sequence', scopeRef: 'route:POST /orders',
      skeleton: {
        kind: 'sequence', scopeRef: 'route:POST /orders',
        elements: [
          { id: 'participant:a', kind: 'participant', label: 'OrderController', path: 'src/a.js', startLine: 1, endLine: 4 },
          { id: 'participant:b', kind: 'participant', label: 'OrderService', path: 'src/b.js', startLine: 1, endLine: 4 },
        ],
        edges: [{ id: 'message:001', from: 'participant:a', to: 'participant:b', kind: 'call', label: 'create', path: 'src/a.js', startLine: 2, endLine: 2 }],
      },
      diagram: { participants: [{ id: 'participant:a', label: 'Controller' }, { id: 'participant:b' }], messages: [{ id: 'message:001', label: 'create order', returnLabel: 'order' }] },
    };
    const m = aiResultToModel(r);
    expect(m.nodes.map((n) => n.label)).toEqual(['Controller', 'OrderService']);
    expect(m.edges.map((e) => e.label)).toEqual(['1. create order', '1. ↩ order']);
    expect(m.edges[1]).toMatchObject({ from: 'participant:b', to: 'participant:a' });
  });

  it('keeps model-written text as plain strings (escaped by the renderers, never HTML)', () => {
    const r = domainResult({ diagram: { domains: [{ id: 'd', name: HOSTILE, description: HOSTILE, members: ['module:src/auth'] }] } });
    const m = aiResultToModel(r);
    expect(m.nodes[0].label).toBe(HOSTILE);
    const mmd = exportSource(m, 'mermaid');
    expect(mmd).not.toContain('<img');
  });
});

describe('Annotate panel (criterion 5)', () => {
  it('lists the caption and the notes with the computed element they belong to', () => {
    const computed = { type: 'module_graph', kind: 'graph', nodes: [{ id: 'module:src/auth', label: 'src/auth' }], edges: [{ id: 'e1', from: 'a', to: 'b', kind: 'imports' }], boxes: [] };
    const result = { ...domainResult(), kind: 'annotation', diagram: { caption: 'Auth sits at the bottom.', notes: [{ target: 'module:src/auth', note: 'Owns sessions' }, { target: 'e1', note: 'One import' }] } };
    const v = annotationView(result, computed);
    expect(v.caption).toBe('Auth sits at the bottom.');
    expect(v.notes.map((n) => [n.targetLabel, n.note])).toEqual([['src/auth', 'Owns sessions'], ['a → b', 'One import']]);
  });
});

describe('citations (criterion 6)', () => {
  it('shows each citation as an Ask chip', () => {
    const chips = aiCitationChips({ citations: [{ ordinal: 1, targetId: 'symbol:x', path: 'src/orders/invoice.js', startLine: 4, endLine: 9 }] });
    expect(chips).toHaveLength(1);
    expect(chips[0]).toMatchObject({ label: 'invoice.js:4–9', valid: true, path: 'src/orders/invoice.js', startLine: 4, endLine: 9 });
  });
});
