// AIDIAG-002 (FR-120, FR-121, FR-127): the AI diagram graph — skeleton →
// retrieve → guard → generate → validate → store — run with a stubbed
// provider over a seeded insight.db, including the one retry for invalid
// JSON and the guarded (remote) path that writes guard_log.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runDiagram, DIAGRAM_NODES, DIAGRAM_NODE_STEPS, DIAGRAM_REQUEST_KIND, skeletonSha256 } from '../../../../src/main/ai/diagramGraph.js';
import { lookupDiagram, getDiagram } from '../../../../src/main/ai/diagramStore.js';
import { createGuardedSend, REQUEST_KINDS } from '../../../../src/main/ai/guard/guardedSend.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';
import { stubFetch, sse } from './providers/remote/stubFetch.js';

const SESSION_JS = ['// session handling', 'export function createSession(user) {', '  return sign(user.id);', '}', ''].join('\n');
const LOG_JS = ['export const log = (m) => console.log(m);', ''].join('\n');
const FILES = [
  { path: 'src/auth/session.js', content: SESSION_JS },
  { path: 'src/util/log.js', content: LOG_JS },
];

const SKELETON = {
  kind: 'domain',
  scopeRef: '',
  elements: [
    { id: 'm:auth', kind: 'module', label: 'src/auth', path: 'src/auth/session.js', startLine: 1, endLine: 4 },
    { id: 'm:util', kind: 'module', label: 'src/util', path: 'src/util/log.js', startLine: 1, endLine: 1 },
  ],
  edges: [{ id: 'e:1', from: 'm:auth', to: 'm:util', kind: 'import', path: 'src/auth/session.js', startLine: 1, endLine: 1 }],
};

const GOOD = JSON.stringify({
  title: 'Domains',
  domains: [
    { id: 'identity', name: 'Identity', description: 'Sessions', members: ['m:auth', 'm:invented'] },
    { id: 'infra', name: 'Infrastructure', members: ['m:util'] },
  ],
});

/** A stubbed local provider: each generate() call streams the next scripted reply. */
function stubProvider(replies, { provider = 'embedded', model = 'qwen-3b', remote = false } = {}) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider, model, badge: 'Local · Embedded', ...(remote ? { remote: true } : {}) }),
    generate({ messages, signal, format }) {
      calls.push({ messages: structuredClone(messages), format });
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      return createGenerationStream(async (push) => {
        if (reply instanceof Error) throw reply;
        push(reply);
        return { provider, model, text: reply, cancelled: signal?.aborted === true };
      });
    },
  };
}

describe('ai/diagramGraph', () => {
  let t;
  let db;
  const base = (extra = {}) => ({
    db,
    commitSha: COMMIT_A,
    kind: 'domain',
    scopeRef: '',
    buildSkeleton: () => structuredClone(SKELETON),
    now: () => 1_800_000_000,
    ...extra,
  });

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
  });
  afterEach(() => t.cleanup());

  it('declares the fixed nodes in order and accepts diagram as a guard_log request kind', () => {
    expect(DIAGRAM_NODES).toEqual(['skeleton', 'retrieve', 'guard', 'generate', 'validate', 'store']);
    expect(DIAGRAM_REQUEST_KIND).toBe('diagram');
    expect(REQUEST_KINDS).toContain('diagram');
    for (const n of DIAGRAM_NODES) expect(typeof DIAGRAM_NODE_STEPS[n]).toBe('string');
  });

  it('runs skeleton → retrieve → guard → generate → validate → store with the active provider', async () => {
    const provider = stubProvider([GOOD]);
    const requested = [];
    const events = [];
    const out = await runDiagram({
      ...base(),
      getProvider: (kind) => (requested.push(kind), provider),
      onEvent: (e) => events.push(e),
    });

    expect(out.status).toBe('done');
    expect(requested).toEqual(['diagram']);
    expect(events.filter((e) => e.type === 'node').map((e) => e.node)).toEqual(DIAGRAM_NODES);
    expect(provider.calls).toHaveLength(1);

    // The model sees the skeleton IDs and the snippets read from raw_blob_content.
    const prompt = provider.calls[0].messages.map((m) => m.content).join('\n');
    expect(prompt).toContain('m:auth');
    expect(prompt).toContain('e:1');
    expect(prompt).toContain('export function createSession(user) {');

    expect(out.provider).toBe('embedded');
    expect(out.model).toBe('qwen-3b');
    expect(out.attempts).toBe(1);
    expect(out.dropped).toBe(1); // m:invented
    expect(out.skeletonSha256).toBe(skeletonSha256(SKELETON));
    expect(out.skeletonSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(out.guardLogId).toBeNull();
    expect(out.diagram.domains.find((d) => d.id === 'identity').members).toEqual(['m:auth']);

    const stored = getDiagram(db, out.id);
    expect(stored).toMatchObject({ commitSha: COMMIT_A, kind: 'domain', scopeRef: '', provider: 'embedded', model: 'qwen-3b', droppedCount: 1, createdAt: 1_800_000_000 });
    expect(stored.diagram).toEqual(out.diagram);
  });

  it('retries invalid JSON exactly once, telling the model why', async () => {
    const provider = stubProvider(['Sure! The domains are identity and infra.', GOOD]);
    const out = await runDiagram({ ...base(), getProvider: () => provider });
    expect(out.status).toBe('done');
    expect(out.attempts).toBe(2);
    expect(provider.calls).toHaveLength(2);
    const retryPrompt = provider.calls[1].messages.at(-1).content;
    expect(retryPrompt).toMatch(/not valid JSON/i);
  });

  it('fails with the reason after a second invalid reply, and stores nothing', async () => {
    const provider = stubProvider(['not json', '{"title": "still missing domains"}', GOOD]);
    const out = await runDiagram({ ...base(), getProvider: () => provider });
    expect(out.status).toBe('error');
    expect(out.error.code).toBe('invalid_json');
    expect(out.error.message).toMatch(/domains/);
    expect(provider.calls).toHaveLength(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_diagram').get().n).toBe(0);
  });

  it('refuses a remote provider that does not go through the guard, before any request', async () => {
    const provider = stubProvider([GOOD], { provider: 'openrouter', remote: true });
    const out = await runDiagram({ ...base(), getProvider: () => provider });
    expect(out.status).toBe('error');
    expect(out.error.code).toBe('guard_required');
    expect(provider.calls).toHaveLength(0);
    expect(guardLogRows(db)).toHaveLength(0);
  });

  it('fails cleanly when no provider is set up', async () => {
    const out = await runDiagram({ ...base(), getProvider: () => null });
    expect(out.status).toBe('error');
    expect(out.error.code).toBe('provider_unavailable');
  });

  it('sends a remote request through the guard, which writes a guard_log row with request kind diagram', async () => {
    const env = remoteSetup({ provider: 'openrouter', reply: GOOD });
    const guarded = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch: env.fetch, now: () => 1_800_000_000 });
    const out = await runDiagram({ ...base(), getProvider: (requestKind) => guarded.providerFor({ db, requestKind }) });

    expect(out.status).toBe('done');
    const rows = guardLogRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].request_kind).toBe('diagram');
    expect(rows[0].action).toBe('sent');
    expect(out.guardLogId).toBe(rows[0].id);
    expect(getDiagram(db, out.id).guardLogId).toBe(rows[0].id);
    expect(env.requests).toHaveLength(1);
  });

  it('logs every guarded request, the retry included', async () => {
    let n = 0;
    const env = remoteSetup({ provider: 'openrouter' });
    const { fetch } = stubFetch(() => {
      n += 1;
      const text = n === 1 ? 'no json here' : GOOD;
      return { chunks: [sse([{ choices: [{ delta: { content: text } }] }, '[DONE]'])] };
    });
    const guarded = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch, now: () => 1_800_000_000 });
    const out = await runDiagram({ ...base(), getProvider: (requestKind) => guarded.providerFor({ db, requestKind }) });
    expect(out.status).toBe('done');
    expect(out.attempts).toBe(2);
    const rows = guardLogRows(db);
    expect(rows.map((r) => r.request_kind)).toEqual(['diagram', 'diagram']);
    expect(out.guardLogId).toBe(rows[1].id);
  });

  it('keys stored results by commit and skeleton hash, and reports out of date when the skeleton changes', async () => {
    const out = await runDiagram({ ...base(), getProvider: () => stubProvider([GOOD]) });
    const key = { commitSha: COMMIT_A, kind: 'domain', scopeRef: '' };

    const current = lookupDiagram(db, { ...key, skeletonSha256: skeletonSha256(SKELETON) });
    expect(current.id).toBe(out.id);
    expect(current.outOfDate).toBe(false);

    const changed = { ...SKELETON, elements: [...SKELETON.elements, { id: 'm:new', kind: 'module', label: 'src/new', path: 'src/util/log.js', startLine: 1, endLine: 1 }] };
    const stale = lookupDiagram(db, { ...key, skeletonSha256: skeletonSha256(changed) });
    expect(stale.id).toBe(out.id);
    expect(stale.outOfDate).toBe(true);

    expect(lookupDiagram(db, { ...key, kind: 'c4', skeletonSha256: skeletonSha256(SKELETON) })).toBeNull();
  });

  it('stores the question text for a question diagram and needs one', async () => {
    const skeleton = { ...structuredClone(SKELETON), kind: 'question' };
    const reply = JSON.stringify({ elements: [{ id: 'm:auth', citations: [{ path: 'src/auth/session.js', startLine: 2, endLine: 3 }] }], edges: [] });
    const out = await runDiagram({
      ...base({ kind: 'question', question: 'How is a session made?', buildSkeleton: () => skeleton }),
      getProvider: () => stubProvider([reply]),
    });
    expect(out.status).toBe('done');
    const stored = getDiagram(db, out.id);
    expect(stored.question).toBe('How is a session made?');
    expect(stored.citations).toEqual([
      expect.objectContaining({ ordinal: 1, targetId: 'm:auth', path: 'src/auth/session.js', startLine: 2, endLine: 3 }),
    ]);

    await expect(runDiagram({ ...base({ kind: 'question', buildSkeleton: () => skeleton }), getProvider: () => stubProvider([reply]) })).rejects.toThrow(TypeError);
  });

  it('fails when the skeleton cannot be built or is empty', async () => {
    const noBuilder = await runDiagram({ ...base({ buildSkeleton: undefined }), getProvider: () => stubProvider([GOOD]) });
    expect(noBuilder.status).toBe('error');
    expect(noBuilder.error.code).toBe('skeleton_unavailable');

    const empty = await runDiagram({ ...base({ buildSkeleton: () => ({ kind: 'domain', scopeRef: '', elements: [], edges: [] }) }), getProvider: () => stubProvider([GOOD]) });
    expect(empty.status).toBe('error');
    expect(empty.error.code).toBe('empty_skeleton');
  });

  it('is cancelled by an aborted signal without storing anything', async () => {
    const ac = new AbortController();
    ac.abort();
    const out = await runDiagram({ ...base(), signal: ac.signal, getProvider: () => stubProvider([GOOD]) });
    expect(out.status).toBe('cancelled');
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_diagram').get().n).toBe(0);
  });
});
