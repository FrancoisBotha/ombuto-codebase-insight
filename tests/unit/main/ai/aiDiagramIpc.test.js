// AIDIAG-005: diagrams:generateAi / diagrams:cancelAi / diagrams:getAi and the
// AI types' availability for diagrams:list. The handlers run the real diagram
// graph (LangGraph.js) over a seeded insight.db with a stubbed provider and an
// injected skeleton builder; streamed events go to a fake window (sender).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createAiDiagramHandlers, AI_DIAGRAM_UNAVAILABLE, AI_DIAGRAM_LABELS } from '../../../../src/main/ai/aiDiagramIpc.js';
import { AI_DIAGRAM_KINDS } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';
import { setCallGraphSource } from '../../../../src/main/ai/diagramSkeletons/callGraph.js';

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
    {
      id: 'identity',
      name: 'Identity',
      members: ['m:auth', 'm:invented'],
      citations: [{ path: 'src/auth/session.js', startLine: 2, endLine: 3 }],
    },
    { id: 'infra', name: 'Infrastructure', members: ['m:util'] },
  ],
});

/** A local provider stub. `hold` makes generate() wait until the run is aborted. */
function stubProvider(reply = GOOD, { hold = false, provider = 'embedded', model = 'qwen-3b' } = {}) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider, model, badge: 'Local · Embedded' }),
    generate({ messages, signal }) {
      calls.push(messages);
      return createGenerationStream(async (push) => {
        if (hold) {
          await new Promise((resolve) => (signal?.aborted ? resolve() : signal?.addEventListener('abort', resolve, { once: true })));
          return { provider, model, text: '', cancelled: true };
        }
        push(reply);
        return { provider, model, text: reply, cancelled: false };
      });
    },
  };
}

function fakeSender(id = 1) {
  const sent = [];
  const listeners = {};
  return {
    id,
    sent,
    send: (channel, payload) => sent.push({ channel, payload }),
    isDestroyed: () => false,
    once: (name, fn) => (listeners[name] = fn),
    destroy: () => listeners.destroyed?.(),
  };
}

/** Resolves when the sender has received an event matching `pred`. */
function waitFor(sender, pred, ms = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const hit = sender.sent.find((s) => s.channel === IPC.DIAGRAMS_AI_EVENT && pred(s.payload));
      if (hit) return resolve(hit.payload);
      if (Date.now() - started > ms) return reject(new Error('timed out waiting for a diagram event'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

const ended = (e) => e.type === 'done' || e.type === 'cancelled' || e.type === 'error';

describe('ai/aiDiagramIpc', () => {
  let t;
  let repo;
  let provider;
  let providerReady;

  const make = (extra = {}) =>
    createAiDiagramHandlers({
      currentRepo: () => repo,
      openDb: () => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }),
      resolveProvider: () => (provider ? { ok: true, provider } : { ok: false, code: 'model_not_downloaded', message: 'The model is not downloaded yet.' }),
      providerStatus: () => providerReady,
      buildSkeleton: ({ kind }) => ({ ...structuredClone(SKELETON), kind }),
      now: () => 1_800_000_000,
      ...extra,
    });

  const rowCount = () => t.db.prepare('SELECT COUNT(*) AS n FROM ai_diagram').get().n;

  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
    repo = { repoId: 'r1', path: t.repoPath, headSha: COMMIT_A };
    provider = stubProvider();
    providerReady = { ok: true };
  });
  afterEach(() => t.cleanup());

  it('generateAi starts a run and streams per-node progress to the requesting window, then done', async () => {
    const h = make();
    const sender = fakeSender();
    const started = h.generate(sender, 'domain', '', null);
    expect(started).toMatchObject({ ok: true, kind: 'domain', scopeRef: '' });
    expect(typeof started.requestId).toBe('string');

    const done = await waitFor(sender, ended);
    expect(done.type).toBe('done');
    const events = sender.sent.filter((s) => s.channel === IPC.DIAGRAMS_AI_EVENT).map((s) => s.payload);
    expect(events.every((e) => e.requestId === started.requestId)).toBe(true);
    const steps = events.filter((e) => e.type === 'node').map((e) => e.step);
    expect(steps).toEqual(expect.arrayContaining(['building_skeleton', 'retrieving', 'checking', 'generating', 'validating']));
    expect(steps.indexOf('building_skeleton')).toBeLessThan(steps.indexOf('generating'));
    expect(steps.indexOf('generating')).toBeLessThan(steps.indexOf('validating'));

    expect(done.result).toMatchObject({ kind: 'domain', provider: 'embedded', model: 'qwen-3b', dropped: 1, outOfDate: false });
    expect(done.result.guard).toMatchObject({ guarded: false, guardLogId: null });
    expect(rowCount()).toBe(1);
    expect(h.activeCount()).toBe(0);
  });

  it('cancelAi stops a running generation and stores nothing', async () => {
    provider = stubProvider(GOOD, { hold: true });
    const h = make();
    const sender = fakeSender();
    const { requestId } = h.generate(sender, 'domain', '', null);
    await waitFor(sender, (e) => e.type === 'node' && e.step === 'generating');

    expect(h.cancel(fakeSender(2), requestId)).toBe(false); // only the window that started it
    expect(h.cancel(sender, requestId)).toBe(true);
    const last = await waitFor(sender, ended);
    expect(last.type).toBe('cancelled');
    expect(rowCount()).toBe(0);
    expect(h.cancel(sender, 'nope')).toBe(false);
  });

  it('cancels the run when the requesting window closes', async () => {
    provider = stubProvider(GOOD, { hold: true });
    const h = make();
    const sender = fakeSender();
    h.generate(sender, 'domain', '', null);
    await waitFor(sender, (e) => e.type === 'node' && e.step === 'generating');
    sender.destroy();
    for (let i = 0; i < 200 && h.activeCount() > 0; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(h.activeCount()).toBe(0);
    expect(rowCount()).toBe(0);
  });

  it('runs one generation at a time', async () => {
    provider = stubProvider(GOOD, { hold: true });
    const h = make();
    const sender = fakeSender();
    const first = h.generate(sender, 'domain', '', null);
    expect(h.generate(sender, 'c4', '', null)).toMatchObject({ ok: false, code: 'busy' });
    h.cancel(sender, first.requestId);
    await waitFor(sender, ended);
  });

  it('validates its arguments', async () => {
    const h = make();
    const sender = fakeSender();
    expect(h.generate(sender, 'nope', '', null)).toMatchObject({ ok: false, code: 'bad_request' });
    expect(h.generate(sender, 'domain', 42, null)).toMatchObject({ ok: false, code: 'bad_request' });
    expect(h.generate(sender, 'domain', '', 'x')).toMatchObject({ ok: false, code: 'bad_request' });
    expect(h.generate(sender, 'question', '', {})).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await h.get('nope', '', null)).toMatchObject({ ok: false, code: 'bad_request' });
    repo = null;
    expect(h.generate(sender, 'domain', '', null)).toMatchObject({ ok: false, code: 'no_repo' });
    expect(await h.get('domain', '', null)).toMatchObject({ ok: false, code: 'no_repo' });
  });

  it('getAi returns the latest stored result for the commit with provider, model, dropped count, citations, guard state and out-of-date', async () => {
    const h = make();
    expect(await h.get('domain', '', null)).toMatchObject({ ok: true, kind: 'domain', scopeRef: '', result: null });

    const sender = fakeSender();
    h.generate(sender, 'domain', '', null);
    await waitFor(sender, ended);

    const got = await h.get('domain', '', null);
    expect(got.ok).toBe(true);
    expect(got.result).toMatchObject({
      kind: 'domain',
      scopeRef: '',
      commitSha: COMMIT_A,
      provider: 'embedded',
      model: 'qwen-3b',
      dropped: 1,
      createdAt: 1_800_000_000,
      outOfDate: false,
      guard: { guarded: false, guardLogId: null, action: null },
    });
    expect(got.result.citations).toEqual([expect.objectContaining({ targetId: 'identity', path: 'src/auth/session.js', startLine: 2, endLine: 3 })]);
    expect(got.result.diagram.domains.map((d) => d.id)).toEqual(expect.arrayContaining(['identity', 'infra']));
    expect(got.result.skeleton.elements.map((e) => e.id)).toEqual(['m:auth', 'm:util']);

    // The skeleton changed since: the stored result is out of date.
    const changed = make({
      buildSkeleton: ({ kind }) => ({
        ...structuredClone(SKELETON),
        kind,
        elements: [...SKELETON.elements, { id: 'm:new', kind: 'module', label: 'src/new', path: 'src/util/log.js', startLine: 1, endLine: 1 }],
      }),
    });
    expect((await changed.get('domain', '', null)).result.outOfDate).toBe(true);

    // Another scope or kind has nothing stored.
    expect((await h.get('domain', 'src/auth', null)).result).toBeNull();
    expect((await h.get('c4', '', null)).result).toBeNull();
  });

  it('getAi reports the guard state of a remote (guarded) result', async () => {
    const env = remoteSetup({ provider: 'openrouter', reply: GOOD });
    const guarded = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch: env.fetch, now: () => 1_800_000_000 });
    const h = make({ resolveProvider: ({ db, requestKind }) => ({ ok: true, provider: guarded.providerFor({ db, requestKind }) }) });
    const sender = fakeSender();
    h.generate(sender, 'domain', '', null);
    const done = await waitFor(sender, ended);
    expect(done.type).toBe('done');

    const rows = guardLogRows(t.db);
    expect(rows).toHaveLength(1);
    expect(rows[0].request_kind).toBe('diagram');
    const got = (await h.get('domain', '', null)).result;
    expect(got.guard).toMatchObject({ guarded: true, guardLogId: rows[0].id, action: 'sent' });
    expect(got.provider).toBe('openrouter');
  });

  it('lists every AI type with its availability', () => {
    const h = make();
    const types = h.types();
    expect(types.map((x) => x.kind)).toEqual(AI_DIAGRAM_KINDS);
    for (const x of types) expect(x.label).toBe(AI_DIAGRAM_LABELS[x.kind]);
    const byKind = Object.fromEntries(types.map((x) => [x.kind, x]));
    expect(byKind.domain).toMatchObject({ available: true, reason: null });
    expect(byKind.c4).toMatchObject({ available: true, reason: null });
    expect(byKind.annotation).toMatchObject({ available: true, reason: null });
    // No Epic 19 call paths: sequence is unavailable whatever the provider.
    expect(byKind.sequence).toMatchObject({ available: false, code: 'no_call_paths', reason: AI_DIAGRAM_UNAVAILABLE.no_call_paths });
  });

  it('marks every AI type unavailable without an AI provider set up, and refuses to generate', () => {
    providerReady = { ok: false, code: 'model_not_downloaded', message: 'The model is not downloaded yet.' };
    provider = null;
    const h = make();
    const byKind = Object.fromEntries(h.types().map((x) => [x.kind, x]));
    for (const kind of ['c4', 'domain', 'annotation']) {
      expect(byKind[kind]).toMatchObject({ available: false, code: 'no_provider', reason: AI_DIAGRAM_UNAVAILABLE.no_provider });
    }
    expect(byKind.sequence).toMatchObject({ available: false, code: 'no_call_paths' });

    const sender = fakeSender();
    expect(h.generate(sender, 'domain', '', null)).toMatchObject({ ok: false, code: 'no_provider' });
    expect(h.generate(sender, 'sequence', 'GET /orders', null)).toMatchObject({ ok: false, code: 'no_call_paths' });
    expect(sender.sent).toHaveLength(0);
  });

  it('with the graph\'s own builders, question is available and sequence follows the Epic 19 call graph', () => {
    const plain = (extra = {}) => make({ buildSkeleton: undefined, ...extra });
    const byKind = (h) => Object.fromEntries(h.types().map((x) => [x.kind, x]));

    const none = byKind(plain());
    for (const kind of ['c4', 'domain', 'annotation', 'question']) expect(none[kind]).toMatchObject({ available: true, code: null, reason: null });
    expect(none.sequence).toMatchObject({ available: false, code: 'no_call_paths', reason: AI_DIAGRAM_UNAVAILABLE.no_call_paths });

    // A repo with an Epic 19 call graph: sequence is available (provider set up).
    const callGraph = { callPath: () => null };
    expect(byKind(plain({ callGraph })).sequence).toMatchObject({ available: true, code: null, reason: null });

    // The registered call graph source counts too.
    setCallGraphSource(callGraph);
    try {
      expect(byKind(plain()).sequence).toMatchObject({ available: true, code: null });
    } finally {
      setCallGraphSource(null);
    }

    // No provider: still unavailable with the provider reason.
    providerReady = { ok: false, code: 'no_provider', message: 'x' };
    expect(byKind(plain({ callGraph })).sequence).toMatchObject({ available: false, code: 'no_provider' });
    expect(byKind(plain()).question).toMatchObject({ available: false, code: 'no_provider' });
  });

  it('generates a sequence diagram with the graph\'s sequence builder from the Epic 19 call path', async () => {
    const SEQ = JSON.stringify({ title: 'Login', participants: [], messages: [] });
    provider = stubProvider(SEQ);
    const callGraph = {
      callPath: () => ({
        participants: [
          { id: 'a', label: 'session', path: 'src/auth/session.js', startLine: 1, endLine: 4 },
          { id: 'b', label: 'log', path: 'src/util/log.js', startLine: 1, endLine: 1 },
        ],
        messages: [{ from: 'a', to: 'b', label: 'log()', path: 'src/auth/session.js', line: 3 }],
      }),
    };
    const h = make({ buildSkeleton: undefined, callGraph });
    const sender = fakeSender();
    const started = h.generate(sender, 'sequence', 'function:src/auth/session.js#createSession', null);
    expect(started).toMatchObject({ ok: true, kind: 'sequence' });
    const last = await waitFor(sender, (e) => ended(e) || e.type === 'unavailable');
    // Not refused for a missing builder: the graph's sequence builder ran.
    expect(last.error?.code).not.toBe('skeleton_unavailable');
    expect(sender.sent.some((s) => s.payload.type === 'node' && s.payload.step === 'building_skeleton')).toBe(true);
    expect(sender.sent.some((s) => s.payload.type === 'node' && s.payload.step === 'generating')).toBe(true);
    expect(h.activeCount()).toBe(0);
  });

  it('sends a run the graph finds unavailable (no Epic 19 call path for the target) as unavailable with a reason, storing nothing', async () => {
    const h = make({ buildSkeleton: undefined, callGraph: { callPath: () => null } });
    const sender = fakeSender();
    const { requestId } = h.generate(sender, 'sequence', 'route:GET /orders', null);
    const last = await waitFor(sender, (e) => ended(e) || e.type === 'unavailable');
    expect(last).toMatchObject({ requestId, type: 'unavailable', kind: 'sequence', code: 'sequence_unavailable' });
    expect(last.reason).toMatch(/no call path/i);
    expect(sender.sent.filter((s) => ['done', 'cancelled', 'error', 'unavailable'].includes(s.payload.type))).toHaveLength(1);
    expect(rowCount()).toBe(0);
    expect(h.activeCount()).toBe(0);
  });

  it('marks every AI type unavailable with no repository open', () => {
    repo = null;
    const types = make().types();
    expect(types.every((x) => x.available === false && x.code === 'no_repo' && typeof x.reason === 'string')).toBe(true);
  });
});
