// AIDIAG-004 (FR-122, FR-126): a diagram graph run per kind — sequence and
// question — with a stub provider and the default skeleton builders, the
// prompts and output schemas registered for both kinds, the sequence type
// reported unavailable without an Epic 19 call path, and question citations
// validated against raw_* lines and stored in ai_diagram_citation.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runDiagram, DIAGRAM_KIND_SPECS } from '../../../../src/main/ai/diagramGraph.js';
import { buildSequenceSkeleton } from '../../../../src/main/ai/diagramSkeletons/sequenceSkeleton.js';
import { buildQuestionSkeleton } from '../../../../src/main/ai/diagramSkeletons/questionSkeleton.js';
import { getDiagram } from '../../../../src/main/ai/diagramStore.js';
import { OUTPUT_SCHEMAS } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { clearVectorCache } from '../../../../src/main/ai/semanticRetrieval.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import { seedShop, stubCallGraph } from './sequenceQuestionFixture.js';

const P = {
  routes: 'participant:file:src/orders/routes.js',
  order: 'participant:file:src/orders/order.js',
  invoice: 'participant:file:src/billing/invoice.js',
};
const S = {
  postOrder: 'symbol:src/orders/routes.js#postOrder',
  Order: 'symbol:src/orders/order.js#Order',
  Invoice: 'symbol:src/billing/invoice.js#Invoice',
};

function stubProvider(replies) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider: 'embedded', model: 'qwen-3b', badge: 'Local · Embedded' }),
    generate({ messages, signal }) {
      calls.push({ messages: structuredClone(messages) });
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      return createGenerationStream(async (push) => {
        push(reply);
        return { provider: 'embedded', model: 'qwen-3b', text: reply, cancelled: signal?.aborted === true };
      });
    },
  };
}

describe('ai/diagramGraph — sequence and question kinds', () => {
  let t;
  let db;
  let ids;
  beforeEach(() => {
    clearVectorCache();
    t = makeTempDb();
    db = t.db;
    ids = seedShop(db);
  });
  afterEach(() => t.cleanup());

  it('registers the sequence and question prompts, output schemas and skeleton builders with the graph', () => {
    const seq = DIAGRAM_KIND_SPECS.sequence;
    expect(seq.outputSchema).toBe(OUTPUT_SCHEMAS.sequence);
    expect(seq.outputSchema.properties.messages.items.properties).toHaveProperty('returnLabel');
    expect(seq.task).toMatch(/order/i);
    expect(seq.task).toMatch(/merge/i);
    expect(seq.task).toMatch(/drop/i);
    expect(seq.task).toMatch(/helper/i);
    expect(seq.task).toMatch(/return/i);
    expect(seq.buildSkeleton).toBe(buildSequenceSkeleton);

    const q = DIAGRAM_KIND_SPECS.question;
    expect(q.outputSchema).toBe(OUTPUT_SCHEMAS.question);
    expect(q.task).toMatch(/cite/i);
    expect(q.buildSkeleton).toBe(buildQuestionSkeleton);
  });

  it('runs a sequence diagram from the Epic 19 call path with a stub provider', async () => {
    const reply = JSON.stringify({
      title: 'Placing an order',
      participants: [
        { id: P.routes, label: 'Orders API' },
        { id: P.invoice, label: 'Billing' },
        { id: 'participant:file:src/invented.js', label: 'Ghost' },
      ],
      // reordered, the helper call (message:003, audit) dropped
      messages: [
        { id: 'message:002', label: 'createInvoice(order)', returnLabel: 'Invoice' },
        { id: 'message:001', label: 'new Order(body)', returnLabel: 'order' },
      ],
    });
    const provider = stubProvider([reply]);
    const events = [];
    const out = await runDiagram({
      db,
      commitSha: COMMIT_A,
      kind: 'sequence',
      scopeRef: 'route:POST /orders',
      callGraph: stubCallGraph(),
      getProvider: () => provider,
      now: () => 1_800_000_000,
      onEvent: (e) => events.push(e),
    });

    expect(out.status).toBe('done');
    const [system, user] = provider.calls[0].messages.map((m) => m.content);
    expect(system).toContain('returnLabel');
    expect(user).toContain(DIAGRAM_KIND_SPECS.sequence.task);
    expect(user).toContain('message:003');
    expect(user).toContain('return createInvoice(order);');

    expect(out.diagram.messages).toEqual([
      { id: 'message:002', label: 'createInvoice(order)', returnLabel: 'Invoice' },
      { id: 'message:001', label: 'new Order(body)', returnLabel: 'order' },
    ]);
    // participants come only from the path: the invented one is dropped, message endpoints are kept
    expect(out.diagram.participants.map((p) => p.id).sort()).toEqual([P.invoice, P.order, P.routes].sort());
    expect(out.dropped).toBe(1);
    expect(getDiagram(db, out.id)).toMatchObject({ kind: 'sequence', scopeRef: 'route:POST /orders', droppedCount: 1 });
  });

  it('reports the sequence type unavailable, with a reason, when there is no Epic 19 call path', async () => {
    const provider = stubProvider(['{}']);
    for (const callGraph of [undefined, stubCallGraph({ paths: {} })]) {
      const events = [];
      const out = await runDiagram({
        db,
        commitSha: COMMIT_A,
        kind: 'sequence',
        scopeRef: 'route:GET /missing',
        ...(callGraph ? { callGraph } : {}),
        getProvider: () => provider,
        onEvent: (e) => events.push(e),
      });
      expect(out).toMatchObject({ status: 'unavailable', kind: 'sequence', code: 'sequence_unavailable' });
      expect(out.reason).toMatch(/call (path|graph)/i);
      expect(events.at(-1)).toMatchObject({ type: 'unavailable' });
      expect(events.some((e) => e.type === 'error')).toBe(false);
    }
    expect(provider.calls).toHaveLength(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_diagram').get().n).toBe(0);
  });

  it('runs a question diagram with a stub provider; every element cites lines, validated and stored', async () => {
    const reply = JSON.stringify({
      title: 'Order to invoice',
      elements: [
        { id: S.Order, label: 'The order', citations: [{ path: 'src/orders/order.js', startLine: 1, endLine: 5 }] },
        { id: S.Invoice, label: 'The invoice', citations: [{ path: 'src/billing/invoice.js', startLine: 90, endLine: 99 }] },
        { id: 'symbol:src/invented.js#Ghost', label: 'Ghost' },
      ],
      edges: [{ id: `type:association:${S.Invoice}->${S.Order}`, label: 'bills' }],
    });
    const provider = stubProvider([reply]);
    const out = await runDiagram({
      db,
      commitSha: COMMIT_A,
      kind: 'question',
      question: 'How does an order become an invoice?',
      callGraph: stubCallGraph({ ids }),
      getProvider: () => provider,
      now: () => 1_800_000_000,
    });

    expect(out.status).toBe('done');
    const user = provider.calls[0].messages[1].content;
    expect(user).toContain('Question: How does an order become an invoice?');
    expect(user).toContain(S.postOrder);

    expect(out.diagram.elements.map((e) => e.id)).toEqual([S.Order, S.Invoice]);
    for (const e of out.diagram.elements) expect(e.citations.length).toBeGreaterThan(0);
    // the bad citation is dropped and replaced by the element's own skeleton lines
    expect(out.diagram.elements[1].citations).toEqual([{ path: 'src/billing/invoice.js', startLine: 3, endLine: 5 }]);
    expect(out.dropped).toBe(2); // the invented element and the bad citation

    const stored = getDiagram(db, out.id);
    expect(stored).toMatchObject({ kind: 'question', question: 'How does an order become an invoice?', droppedCount: 2 });
    expect(stored.citations.map((c) => [c.targetId, c.path, c.startLine, c.endLine])).toEqual([
      [S.Order, 'src/orders/order.js', 1, 5],
      [S.Invoice, 'src/billing/invoice.js', 3, 5],
    ]);
    for (const c of stored.citations) expect(c.blobSha).toMatch(/^[0-9a-f]{40}$/);
  });
});
