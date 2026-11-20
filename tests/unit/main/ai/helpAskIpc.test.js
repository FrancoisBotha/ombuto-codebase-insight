// HELP-008 (FR-146, FR-147): help:ask / help:cancel and the help event
// stream, driven with a fake provider and stub senders: no-provider, the code
// question handoff, streaming, cancel within 1 s, per-screen session history
// in memory, local providers not logging and remote ones logging 'help'.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHelpAskHandlers, HELP_HISTORY_TURNS } from '../../../../src/main/ai/helpAskIpc.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { makeTempDb } from '../queries/seedInsightDb.js';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';
import { fakeProvider } from './helpFakeProvider.js';

const GOOD = 'It has the highest churn × complexity [screen data].';
const REPO = { repoId: 'r1', path: '/tmp/repo', headSha: 'a'.repeat(40) };

function stubSender(id = 1) {
  const sent = [];
  let onDestroyed = null;
  return {
    id,
    sent,
    send: (channel, payload) => sent.push({ channel, payload }),
    isDestroyed: () => false,
    once: (ev, fn) => ev === 'destroyed' && (onDestroyed = fn),
    destroy: () => onDestroyed?.(),
  };
}

/** Resolves once the sender has received a final event for requestId. */
async function finalEvent(sender, requestId, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const hit = sender.sent.find((s) => s.payload.requestId === requestId && ['done', 'cancelled', 'error'].includes(s.payload.type));
    if (hit) return hit.payload;
    if (Date.now() > end) throw new Error('no final event');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function setup({ provider = fakeProvider([GOOD]), status = { ok: true, remote: false }, repo = REPO, openDb, resolveProvider } = {}) {
  const resolved = [];
  const handlers = createHelpAskHandlers({
    currentRepo: () => repo,
    openDb: openDb ?? vi.fn(() => { throw new Error('local providers need no database'); }),
    providerStatus: () => status,
    resolveProvider: resolveProvider ?? ((opts) => (resolved.push(opts), { ok: true, provider })),
    screenContext: (descriptor) => ({ screen: descriptor.screen, text: 'Top file: src/billing/invoice.js churn 42.', facts: {}, truncated: false }),
    defer: (fn) => setImmediate(fn),
  });
  return { handlers, resolved, provider };
}

describe('ai/helpAskIpc', () => {
  it('with no provider configured, help:ask returns { ok: false, code: "no-provider" }', () => {
    const { handlers } = setup({ status: { ok: false, code: 'model_not_downloaded', message: 'Download it.' } });
    const out = handlers.ask(stubSender(), { screen: 'hotspots', question: 'Why is the top file first?' });
    expect(out).toMatchObject({ ok: false, code: 'no-provider' });
  });

  it('with no provider service at all, help:ask returns no-provider', () => {
    const handlers = createHelpAskHandlers({ currentRepo: () => REPO, openDb: () => null, resolveProvider: () => ({ ok: false, code: 'x' }) });
    expect(handlers.ask(stubSender(), { screen: 'hotspots', question: 'Why?' })).toMatchObject({ ok: false, code: 'no-provider' });
  });

  it('rejects a bad request', () => {
    const { handlers } = setup();
    expect(handlers.ask(stubSender(), { screen: 'nowhere', question: 'Why?' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(handlers.ask(stubSender(), { screen: 'hotspots', question: '  ' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(handlers.ask(stubSender(), null)).toMatchObject({ ok: false, code: 'bad_request' });
  });

  it('hands a code question off to Ask the Codebase with the question prefilled, without calling the provider', () => {
    const { handlers, provider } = setup();
    const sender = stubSender();
    const out = handlers.ask(sender, { screen: 'hotspots', question: 'Where is calculateTotal defined?' });
    expect(out).toEqual({ ok: true, handoff: { target: 'ask', question: 'Where is calculateTotal defined?', message: expect.any(String) } });
    expect(provider.calls).toHaveLength(0);
    expect(sender.sent).toHaveLength(0);
  });

  it('streams the answer to the requesting window on the help event channel', async () => {
    const { handlers, resolved } = setup();
    const sender = stubSender();
    const start = handlers.ask(sender, { screen: 'hotspots', question: 'Why is the top file first?', descriptor: { selection: null, filters: {} } });
    expect(start).toMatchObject({ ok: true, requestId: expect.any(String), screen: 'hotspots' });
    const done = await finalEvent(sender, start.requestId);

    expect(sender.sent.every((s) => s.channel === IPC.HELP_EVENT)).toBe(true);
    expect(IPC.HELP_EVENT).toBe('help:event');
    const tokens = sender.sent.filter((s) => s.payload.type === 'token').map((s) => s.payload.token);
    expect(tokens.join('')).toBe(GOOD);
    expect(done.type).toBe('done');
    expect(done.result).toMatchObject({ sources: ['screen data'], provider: 'embedded', guarded: false });
    expect(resolved[0].requestKind).toBe('help');
  });

  it('local providers do not open the database or log', async () => {
    const openDb = vi.fn(() => { throw new Error('should not open'); });
    const { handlers } = setup({ openDb });
    const sender = stubSender();
    const start = handlers.ask(sender, { screen: 'hotspots', question: 'Why is the top file first?' });
    const done = await finalEvent(sender, start.requestId);
    expect(done.type).toBe('done');
    expect(openDb).not.toHaveBeenCalled();
  });

  it('help:cancel stops generation within 1 s', async () => {
    const { handlers } = setup({ provider: fakeProvider([GOOD], { slow: true }) });
    const sender = stubSender();
    const start = handlers.ask(sender, { screen: 'hotspots', question: 'Why is the top file first?' });
    const end = Date.now() + 2000;
    while (!sender.sent.some((s) => s.payload.type === 'token') && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
    expect(handlers.cancel(stubSender(2), start.requestId)).toBe(false); // another window cannot
    const t0 = Date.now();
    expect(handlers.cancel(sender, start.requestId)).toBe(true);
    const final = await finalEvent(sender, start.requestId);
    expect(final.type).toBe('cancelled');
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(handlers.history('hotspots')).toEqual([]);
  });

  it('keeps history per screen, in memory, for the session; the next question sees it', async () => {
    const provider = fakeProvider([GOOD]);
    const { handlers } = setup({ provider });
    const sender = stubSender();
    const a = handlers.ask(sender, { screen: 'hotspots', question: 'Why is the top file first?' });
    await finalEvent(sender, a.requestId);
    expect(handlers.history('hotspots')).toEqual([{ question: 'Why is the top file first?', answer: expect.any(String), sources: ['screen data'] }]);
    expect(handlers.history('overview')).toEqual([]);

    const b = handlers.ask(sender, { screen: 'hotspots', question: 'And the second?' });
    await finalEvent(sender, b.requestId);
    const msgs = provider.calls[1].messages;
    expect(msgs.some((m) => m.role === 'user' && m.content === 'Why is the top file first?')).toBe(true);
    expect(handlers.history('hotspots')).toHaveLength(2);

    // A fresh handler set (a new session) starts empty: nothing is stored.
    const fresh = setup().handlers;
    expect(fresh.history('hotspots')).toEqual([]);
    expect(HELP_HISTORY_TURNS).toBeGreaterThan(0);
  });

  it('one help question at a time', async () => {
    const { handlers } = setup({ provider: fakeProvider([GOOD], { slow: true }) });
    const sender = stubSender();
    const a = handlers.ask(sender, { screen: 'hotspots', question: 'Why?' });
    expect(handlers.ask(sender, { screen: 'hotspots', question: 'Why again?' })).toMatchObject({ ok: false, code: 'busy' });
    handlers.cancel(sender, a.requestId);
    await finalEvent(sender, a.requestId);
  });

  describe('remote provider', () => {
    let t;
    beforeEach(() => (t = makeTempDb()));
    afterEach(() => t.cleanup());

    it('sends through guardedSend with request kind help and reports the guard_log row', async () => {
      const env = remoteSetup({ provider: 'openrouter', reply: GOOD });
      const guarded = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch: env.fetch, now: () => 1_800_000_000 });
      // Each run opens (and closes) its own connection; the rows are read back through t.db.
      const openDb = vi.fn(() => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }));
      const { handlers } = setup({
        status: { ok: true, remote: true },
        openDb,
        resolveProvider: ({ db, requestKind }) => ({ ok: true, provider: guarded.providerFor({ db, requestKind }) }),
      });
      const sender = stubSender();
      const start = handlers.ask(sender, { screen: 'hotspots', question: 'Why is the top file first?' });
      const done = await finalEvent(sender, start.requestId);
      expect(done.type).toBe('done');
      expect(openDb).toHaveBeenCalledWith(REPO);
      const rows = guardLogRows(t.db);
      expect(rows).toHaveLength(1);
      expect(rows[0].request_kind).toBe('help');
      expect(done.result).toMatchObject({ guarded: true, guardLogId: rows[0].id });
    });

    it('with a remote provider and no repository open, refuses (nowhere to log the request)', () => {
      const { handlers } = setup({ status: { ok: true, remote: true }, repo: null });
      expect(handlers.ask(stubSender(), { screen: 'welcome', question: 'What is this app?' })).toMatchObject({ ok: false, code: 'no_repo' });
    });
  });
});
