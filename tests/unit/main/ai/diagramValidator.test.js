// AIDIAG-002 (FR-121, NFR-034): the AI diagram validator. Model output with
// invented IDs, bad citations and invalid JSON; nothing that is not in the
// skeleton survives, and every drop is counted.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { validateDiagram, MAX_LABEL_LENGTH } from '../../../../src/main/ai/diagramValidator.js';
import { parseDiagramOutput, MAX_ANNOTATION_NOTES, UNASSIGNED_DOMAIN_ID } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';

const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const FILES = [
  { path: 'src/auth/session.js', content: lines(20) },
  { path: 'src/util/log.js', content: lines(5) },
  { path: 'src/billing/invoice.js', content: lines(30) },
];

const el = (id, path, startLine = 1, endLine = 3, kind = 'module') => ({ id, kind, label: id, path, startLine, endLine });
const SKELETON = {
  kind: 'domain',
  scopeRef: '',
  elements: [el('auth', 'src/auth/session.js'), el('util', 'src/util/log.js'), el('billing', 'src/billing/invoice.js')],
  edges: [
    { id: 'e1', from: 'auth', to: 'util', kind: 'import', path: 'src/auth/session.js', startLine: 1, endLine: 1 },
    { id: 'e2', from: 'billing', to: 'auth', kind: 'call', path: 'src/billing/invoice.js', startLine: 4, endLine: 4 },
  ],
};
const sk = (kind) => ({ ...SKELETON, kind });

describe('ai/diagramValidator', () => {
  let t;
  let db;
  const run = (kind, output) => validateDiagram(db, { commitSha: COMMIT_A, kind, skeleton: sk(kind), output });

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
  });
  afterEach(() => t.cleanup());

  it('keeps valid output unchanged and reports nothing dropped', () => {
    const r = run('question', {
      title: 'Auth',
      elements: [{ id: 'auth', label: 'Session' }, { id: 'util' }],
      edges: [{ id: 'e1', label: 'logs' }],
    });
    expect(r.dropped).toBe(0);
    expect(r.droppedItems).toEqual([]);
    expect(r.diagram.elements.map((e) => e.id)).toEqual(['auth', 'util']);
    expect(r.diagram.edges.map((e) => e.id)).toEqual(['e1']);
  });

  it('drops invented elements and edges (question) and counts them', () => {
    const r = run('question', {
      elements: [{ id: 'auth' }, { id: 'PaymentGateway', label: 'Stripe' }, { id: 'util' }],
      edges: [{ id: 'e1' }, { id: 'e99', label: 'made up' }],
    });
    expect(r.diagram.elements.map((e) => e.id)).toEqual(['auth', 'util']);
    expect(r.diagram.edges.map((e) => e.id)).toEqual(['e1']);
    expect(r.dropped).toBe(2);
    expect(r.droppedItems.map((d) => [d.kind, d.id])).toEqual([
      ['element', 'PaymentGateway'],
      ['edge', 'e99'],
    ]);
  });

  it('adds the endpoints of a kept edge, so no edge points at nothing', () => {
    const r = run('question', { elements: [], edges: [{ id: 'e2' }] });
    expect(r.diagram.elements.map((e) => e.id).sort()).toEqual(['auth', 'billing']);
    expect(r.dropped).toBe(0);
  });

  it('drops invented participants and messages (sequence)', () => {
    const r = run('sequence', {
      participants: [{ id: 'billing', label: 'Billing' }, { id: 'Browser' }, { id: 'auth' }],
      messages: [{ id: 'e2', label: 'check session' }, { id: 'eX', label: 'invented call' }, { id: 'e2' }],
    });
    expect(r.diagram.participants.map((p) => p.id)).toEqual(['billing', 'auth']);
    expect(r.diagram.messages.map((m) => m.id)).toEqual(['e2']);
    expect(r.dropped).toBe(3); // Browser, eX, the duplicate e2
  });

  it('drops invented group members and puts every unplaced module in Unassigned (domain)', () => {
    const r = run('domain', {
      domains: [
        { id: 'd-auth', name: 'Identity', description: 'Who you are', members: ['auth', 'ghost-module'] },
        { id: 'd-money', name: 'Money', members: ['billing', 'auth'] },
        { id: 'd-empty', name: 'Nothing', members: ['nope'] },
      ],
    });
    const byId = Object.fromEntries(r.diagram.domains.map((d) => [d.id, d]));
    expect(byId['d-auth'].members).toEqual(['auth']);
    expect(byId['d-money'].members).toEqual(['billing']);
    expect(byId['d-empty']).toBeUndefined();
    expect(byId[UNASSIGNED_DOMAIN_ID].members).toEqual(['util']);
    expect(r.dropped).toBe(3); // ghost-module, the second auth, nope
    const placed = r.diagram.domains.flatMap((d) => d.members).sort();
    expect(placed).toEqual(['auth', 'billing', 'util']);
  });

  it('drops invented members, externals and relationship targets (c4)', () => {
    const r = run('c4', {
      containers: [{ id: 'api', name: 'API', members: ['auth', 'util', 'mystery'] }],
      externals: [{ id: 'billing', name: 'Billing' }, { id: 'stripe', name: 'Stripe' }],
      relationships: [
        { from: 'api', to: 'billing', label: 'bills through' },
        { from: 'api', to: 'stripe', label: 'pays' },
        { from: 'ghost', to: 'api', label: 'haunts' },
      ],
    });
    expect(r.diagram.containers[0].members).toEqual(['auth', 'util']);
    expect(r.diagram.externals.map((e) => e.id)).toEqual(['billing']);
    expect(r.diagram.relationships).toEqual([{ from: 'api', to: 'billing', label: 'bills through' }]);
    expect(r.dropped).toBe(4); // mystery, stripe, the two relationships with an unknown end
  });

  it('drops annotation notes on unknown targets and caps the notes', () => {
    const notes = [{ target: 'auth', note: 'entry point' }, { target: 'nowhere', note: 'invented' }, { target: 'e1', note: 'an edge' }];
    const r = run('annotation', { caption: 'How auth works', notes });
    expect(r.diagram.caption).toBe('How auth works');
    expect(r.diagram.notes.map((n) => n.target)).toEqual(['auth', 'e1']);
    expect(r.dropped).toBe(1);

    const many = Array.from({ length: MAX_ANNOTATION_NOTES + 2 }, (_, i) => ({ target: i % 2 ? 'auth' : 'util', note: `n${i}` }));
    const capped = run('annotation', { caption: 'c', notes: many });
    expect(capped.diagram.notes).toHaveLength(MAX_ANNOTATION_NOTES);
    expect(capped.dropped).toBe(2);
  });

  it('keeps citations that resolve to real raw_* lines and drops the rest', () => {
    const r = run('question', {
      elements: [
        {
          id: 'auth',
          citations: [
            { path: 'src/auth/session.js', startLine: 2, endLine: 6 },
            { path: 'src/auth/session.js', startLine: 15, endLine: 99 }, // past the end of the file
            { path: 'src/not/there.js', startLine: 1, endLine: 2 }, // not in the commit
            { path: 'src/auth/session.js', startLine: 0, endLine: 1 }, // line 0
            { path: 42, startLine: 'a' }, // garbage
          ],
        },
        { id: 'util', citations: [{ path: 'src/util/log.js', startLine: 1, endLine: 5 }] },
      ],
      edges: [],
    });
    expect(r.citations).toEqual([
      { ordinal: 1, targetId: 'auth', path: 'src/auth/session.js', blobSha: fakeBlobSha(`${COMMIT_A}:src/auth/session.js`), startLine: 2, endLine: 6 },
      { ordinal: 2, targetId: 'util', path: 'src/util/log.js', blobSha: fakeBlobSha(`${COMMIT_A}:src/util/log.js`), startLine: 1, endLine: 5 },
    ]);
    expect(r.diagram.elements[0].citations).toEqual([{ path: 'src/auth/session.js', startLine: 2, endLine: 6 }]);
    expect(r.dropped).toBe(4);
    expect(r.droppedItems.filter((d) => d.kind === 'citation')).toHaveLength(4);
  });

  it('treats labels as untrusted text: strings only, trimmed and length-capped', () => {
    const r = run('question', {
      elements: [{ id: 'auth', label: `  ${'x'.repeat(MAX_LABEL_LENGTH + 50)}  ` }, { id: 'util', label: { html: '<b>' } }],
      edges: [],
    });
    expect(r.diagram.elements[0].label).toHaveLength(MAX_LABEL_LENGTH);
    expect(r.diagram.elements[1].label).toBeUndefined();
  });

  it('reports invalid JSON from the model with a reason instead of validating it', () => {
    for (const text of ['not json at all', '{"elements": [', '{"elements": []}']) {
      const parsed = parseDiagramOutput('question', text);
      expect(parsed.ok).toBe(false);
      expect(parsed.reason).toMatch(/\S/);
    }
  });

  it('refuses output that is not an object of the right shape', () => {
    expect(() => run('question', null)).toThrow(TypeError);
    expect(() => run('domain', { elements: [] })).toThrow(TypeError);
  });
});
