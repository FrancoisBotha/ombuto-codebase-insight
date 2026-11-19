// AIDIAG-004 (FR-126): the question skeleton runs Ask retrieval (in the
// selected Epic 16 mode when it is available) and holds the symbols in the
// retrieved snippets plus the import, type and call edges between them.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildQuestionSkeleton, retrieveForQuestion } from '../../../../src/main/ai/diagramSkeletons/questionSkeleton.js';
import { DiagramUnavailableError } from '../../../../src/main/ai/diagramNodes/context.js';
import { assertSkeleton } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { clearVectorCache } from '../../../../src/main/ai/semanticRetrieval.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import { seedShop, seedVectors, stubCallGraph, MODEL } from './sequenceQuestionFixture.js';

const QUESTION = 'How does an order become an invoice?';
const S = {
  postOrder: 'symbol:src/orders/routes.js#postOrder',
  Order: 'symbol:src/orders/order.js#Order',
  Invoice: 'symbol:src/billing/invoice.js#Invoice',
  createInvoice: 'symbol:src/billing/invoice.js#createInvoice',
};

describe('ai/diagramSkeletons/questionSkeleton', () => {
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

  it('holds the symbols in the snippets Ask retrieval returns (lexical by default)', async () => {
    const sk = await buildQuestionSkeleton({ db, commitSha: COMMIT_A, question: QUESTION });
    assertSkeleton(sk);
    expect(sk.kind).toBe('question');
    const elementIds = sk.elements.map((e) => e.id);
    for (const id of Object.values(S)) expect(elementIds).toContain(id);
    // fields and other members are not diagram elements
    expect(elementIds.some((id) => id.includes('Invoice.order'))).toBe(false);
    expect(sk.elements.find((e) => e.id === S.Order)).toMatchObject({ kind: 'class', label: 'Order', path: 'src/orders/order.js', startLine: 1, endLine: 5 });
    expect(sk.retrieval).toMatchObject({ requestedMode: 'lexical', mode: 'lexical', fallbackReason: null });
    expect(sk.retrieval.snippets).toBeGreaterThan(0);
  });

  it('adds the import and type edges between those symbols, tied to their lines', async () => {
    const sk = await buildQuestionSkeleton({ db, commitSha: COMMIT_A, question: QUESTION });
    const edge = (id) => sk.edges.find((e) => e.id === id);

    const type = edge(`type:association:${S.Invoice}->${S.Order}`);
    expect(type).toMatchObject({ from: S.Invoice, to: S.Order, kind: 'type', label: 'association', path: 'src/billing/invoice.js', startLine: 4, endLine: 4 });

    // postOrder uses the imported Order and createInvoice; the import line is the edge's line
    expect(edge(`import:${S.postOrder}->${S.Order}`)).toMatchObject({ kind: 'import', path: 'src/orders/routes.js', startLine: 2, endLine: 2 });
    expect(edge(`import:${S.postOrder}->${S.createInvoice}`)).toMatchObject({ kind: 'import', path: 'src/orders/routes.js', startLine: 1 });
    // invoice.js imports Order but none of its symbols names it, so no symbol-level import edge
    expect(sk.edges.some((e) => e.kind === 'import' && e.from.startsWith('symbol:src/billing/'))).toBe(false);
    expect(sk.callGraph).toMatchObject({ available: false });
  });

  it('adds call edges from the Epic 19 call graph when it is available', async () => {
    const sk = await buildQuestionSkeleton({ db, commitSha: COMMIT_A, question: QUESTION, callGraph: stubCallGraph({ ids }) });
    expect(sk.edges.find((e) => e.id === `call:${S.postOrder}->${S.createInvoice}`)).toMatchObject({
      from: S.postOrder,
      to: S.createInvoice,
      kind: 'call',
      path: 'src/orders/routes.js',
      startLine: 6,
    });
    expect(sk.callGraph).toMatchObject({ available: true });
    // every edge joins two skeleton elements
    const elementIds = new Set(sk.elements.map((e) => e.id));
    for (const e of sk.edges) expect(elementIds.has(e.from) && elementIds.has(e.to)).toBe(true);
  });

  it('uses the selected Epic 16 mode when it is available', async () => {
    seedVectors(db);
    const embed = vi.fn(async (texts) => texts.map(() => Float32Array.from([1, 0, 0])));
    const retrieval = { mode: 'semantic', semantic: { embed, modelId: MODEL, topK: 1 } };
    const sk = await buildQuestionSkeleton({ db, commitSha: COMMIT_A, question: QUESTION, retrieval });
    expect(embed).toHaveBeenCalledWith([QUESTION]);
    expect(sk.retrieval).toMatchObject({ requestedMode: 'semantic', mode: 'semantic', fallbackReason: null, snippets: 1 });
    expect(sk.elements.map((e) => e.id)).toEqual([S.createInvoice]);
  });

  it('falls back to lexical retrieval when the selected mode is unavailable', async () => {
    const r = await retrieveForQuestion(db, { commitSha: COMMIT_A, question: QUESTION, mode: 'hybrid' });
    expect(r).toMatchObject({ requestedMode: 'hybrid', mode: 'lexical', fallbackReason: 'no_model' });
    expect(r.snippets.length).toBeGreaterThan(0);
  });

  it('caps the symbols and says so', async () => {
    const sk = await buildQuestionSkeleton({ db, commitSha: COMMIT_A, question: QUESTION, cap: 2 });
    expect(sk.elements).toHaveLength(2);
    expect(sk.completeness).toMatchObject({ unit: 'symbols', shown: 2, cap: 2, truncated: true });
    expect(sk.completeness.total).toBeGreaterThan(2);
  });

  it('reports unavailable with a reason when retrieval finds no symbols', async () => {
    const req = { db, commitSha: COMMIT_A, question: 'zebra quartz' };
    await expect(buildQuestionSkeleton(req)).rejects.toBeInstanceOf(DiagramUnavailableError);
    await expect(buildQuestionSkeleton(req)).rejects.toMatchObject({ code: 'question_unavailable' });
  });
});
