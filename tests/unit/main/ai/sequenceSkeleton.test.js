// AIDIAG-004 (FR-122): the sequence skeleton is built from the Epic 19
// request-flow / call path only, and is reported unavailable with a reason
// when there is no call path for the target.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildSequenceSkeleton, sequenceAvailability } from '../../../../src/main/ai/diagramSkeletons/sequenceSkeleton.js';
import { parseSequenceTarget, setCallGraphSource, getCallGraphSource } from '../../../../src/main/ai/diagramSkeletons/callGraph.js';
import { DiagramUnavailableError } from '../../../../src/main/ai/diagramNodes/context.js';
import { assertSkeleton } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import { seedShop, stubCallGraph, POST_ORDERS_PATH } from './sequenceQuestionFixture.js';

describe('ai/diagramSkeletons/sequenceSkeleton', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedShop(db);
  });
  afterEach(() => {
    setCallGraphSource(null);
    t.cleanup();
  });

  it('parses route and function targets', () => {
    expect(parseSequenceTarget('route:POST /orders')).toEqual({ kind: 'route', ref: 'route:POST /orders', method: 'POST', path: '/orders' });
    expect(parseSequenceTarget('function:src/billing/invoice.js#createInvoice')).toEqual({
      kind: 'function',
      ref: 'function:src/billing/invoice.js#createInvoice',
      path: 'src/billing/invoice.js',
      name: 'createInvoice',
    });
    expect(parseSequenceTarget('')).toBeNull();
    expect(parseSequenceTarget('module:src/orders')).toBeNull();
  });

  it('builds participants and messages only from the call path, in call order', async () => {
    const callGraph = stubCallGraph();
    const sk = await buildSequenceSkeleton({ db, commitSha: COMMIT_A, scopeRef: 'route:POST /orders', callGraph });
    assertSkeleton(sk);
    expect(callGraph.requests[0]).toMatchObject({ kind: 'route', method: 'POST', path: '/orders' });
    expect(sk.kind).toBe('sequence');
    expect(sk.scopeRef).toBe('route:POST /orders');

    expect(sk.elements.map((e) => e.id)).toEqual(POST_ORDERS_PATH.participants.map((p) => `participant:${p.id}`));
    expect(sk.elements[0]).toMatchObject({ kind: 'participant', label: 'routes.js', path: 'src/orders/routes.js', startLine: 4, endLine: 7 });

    // messages keep the call path's order, each tied to its call site
    expect(sk.edges.map((e) => [e.from, e.to])).toEqual(
      POST_ORDERS_PATH.messages.map((m) => [`participant:${m.from}`, `participant:${m.to}`]),
    );
    expect(sk.edges.map((e) => e.id)).toEqual(['message:001', 'message:002', 'message:003']);
    expect(sk.edges.every((e) => e.kind === 'call')).toBe(true);
    expect(sk.edges[0]).toMatchObject({ label: 'new Order → Order', path: 'src/orders/routes.js', startLine: 5, endLine: 5 });
    expect(sk.edges[2].label).toContain('conditional');
  });

  it('drops messages and participants that are not on the path or not in the commit', async () => {
    const path = structuredClone(POST_ORDERS_PATH);
    path.participants.push({ id: 'file:gone.js', label: 'gone.js', kind: 'file', path: 'gone.js', startLine: 1, endLine: 2 });
    path.participants.push({ id: 'file:README.md', label: 'README', kind: 'file', path: 'README.md', startLine: 1, endLine: 1 }); // in no message
    path.messages.push({ from: 'file:src/orders/routes.js', to: 'file:invented.js', label: 'x', path: 'src/orders/routes.js', line: 6 });
    path.messages.push({ from: 'file:src/orders/routes.js', to: 'file:gone.js', label: 'y', path: 'src/orders/routes.js', line: 6 });
    const callGraph = stubCallGraph({ paths: { 'route:POST /orders': path } });
    const sk = await buildSequenceSkeleton({ db, commitSha: COMMIT_A, scopeRef: 'route:POST /orders', callGraph });
    const ids = sk.elements.map((e) => e.id);
    expect(ids).not.toContain('participant:file:gone.js');
    expect(ids).not.toContain('participant:file:README.md');
    expect(sk.edges).toHaveLength(3);
    expect(sk.completeness).toMatchObject({ unit: 'messages', shown: 3, total: 3, droppedMessages: 2 });
  });

  it('caps the messages and says so', async () => {
    const callGraph = stubCallGraph();
    const sk = await buildSequenceSkeleton({ db, commitSha: COMMIT_A, scopeRef: 'route:POST /orders', callGraph, cap: 2 });
    expect(sk.edges.map((e) => e.id)).toEqual(['message:001', 'message:002']);
    expect(sk.elements).toHaveLength(3); // every participant of a kept message
    expect(sk.completeness).toMatchObject({ shown: 2, total: 3, truncated: true });
  });

  it('reports unavailable with a reason when Epic 19 has no call path for the target', async () => {
    const callGraph = stubCallGraph();
    const req = { db, commitSha: COMMIT_A, scopeRef: 'function:src/orders/routes.js#nothing', callGraph };
    await expect(buildSequenceSkeleton(req)).rejects.toBeInstanceOf(DiagramUnavailableError);
    await expect(buildSequenceSkeleton(req)).rejects.toMatchObject({ code: 'sequence_unavailable', unavailable: true });
    const status = await sequenceAvailability(req);
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/call path/i);
    expect(await sequenceAvailability({ ...req, scopeRef: 'route:POST /orders' })).toEqual({ available: true, reason: null });
  });

  it('reports unavailable when the call graph (Epic 19) is not installed', async () => {
    expect(getCallGraphSource()).toBeNull();
    const status = await sequenceAvailability({ db, commitSha: COMMIT_A, scopeRef: 'route:POST /orders' });
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/call graph/i);
    await expect(buildSequenceSkeleton({ db, commitSha: COMMIT_A, scopeRef: 'route:POST /orders' })).rejects.toMatchObject({
      code: 'sequence_unavailable',
    });
  });

  it('uses the registered Epic 19 call graph when none is passed', async () => {
    setCallGraphSource(stubCallGraph());
    const sk = await buildSequenceSkeleton({ db, commitSha: COMMIT_A, scopeRef: 'route:POST /orders' });
    expect(sk.edges).toHaveLength(3);
  });

  it('reports unavailable for a target that is not a route or function, or a path without calls', async () => {
    const empty = { ...structuredClone(POST_ORDERS_PATH), messages: [] };
    const callGraph = stubCallGraph({ paths: { 'route:GET /empty': empty } });
    for (const scopeRef of ['', 'src/orders', 'route:GET /empty']) {
      const status = await sequenceAvailability({ db, commitSha: COMMIT_A, scopeRef, callGraph });
      expect(status.available).toBe(false);
      expect(typeof status.reason).toBe('string');
    }
  });
});
