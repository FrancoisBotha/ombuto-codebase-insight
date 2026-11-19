// GUARD-005: the guard decision round trip. When the guarded send path needs
// the user (a warn finding, or the Direct API's "ask before each request"),
// main sends the requesting window a decision request — request id, provider,
// model, findings with in-context excerpts, the redacted preview and, with
// "ask before each request", the full payload — and waits for the window's
// send_redacted | send_anyway | cancel. A timeout, a closed window or an
// aborted Ask cancels.
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createGuardDecisionBroker, findingsInContext, DEFAULT_DECISION_TIMEOUT_MS } from '../../../../../src/main/ai/guard/guardDecisions.js';
import { IPC } from '../../../../../src/shared/ipcChannels.js';

function fakeSender(id = 1) {
  const emitter = new EventEmitter();
  const sender = {
    id,
    sent: [],
    destroyed: false,
    send: vi.fn((channel, payload) => sender.sent.push({ channel, payload })),
    isDestroyed: () => sender.destroyed,
    once: (event, fn) => emitter.once(event, fn),
    destroy() {
      sender.destroyed = true;
      emitter.emit('destroyed');
    },
  };
  return sender;
}

/** Manual timers so a timeout can be fired on demand. */
function manualTimers() {
  const timers = new Map();
  let next = 1;
  return {
    timers,
    setTimer: (fn, ms) => {
      const id = next++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    fireAll() {
      for (const [id, t] of [...timers]) {
        timers.delete(id);
        t.fn();
      }
    },
  };
}

const EMAIL = 'jane.doe@example.org';
const ORIGINAL = [
  { role: 'system', content: 'You answer questions about a codebase.' },
  { role: 'user', content: `function owner() {\n  return "${EMAIL}"; // the owner\n}` },
];
const emailStart = ORIGINAL[1].content.indexOf(EMAIL);
const FINDINGS = [{ tier: 'pii', rule: 'email', action: 'warn', span: { start: emailStart, end: emailStart + EMAIL.length }, excerpt: EMAIL, message: 1 }];
const REDACTED = ORIGINAL.map((m, i) => (i === 1 ? { ...m, content: m.content.replace(EMAIL, '[REDACTED:email]') } : m));

function request(overrides = {}) {
  return {
    provider: 'openrouter',
    model: 'vendor/model-test',
    requestKind: 'ask',
    decision: 'warn',
    reason: 'Needs your confirmation before sending. Flagged PII: 1 email.',
    findings: FINDINGS,
    messages: ORIGINAL,
    redactedMessages: REDACTED,
    originalMessages: ORIGINAL,
    askBeforeEachRequest: false,
    ...overrides,
  };
}

const requestEvents = (sender) => sender.sent.filter((e) => e.channel === IPC.GUARD_DECISION_EVENT && e.payload.type === 'request');
const closedEvents = (sender) => sender.sent.filter((e) => e.channel === IPC.GUARD_DECISION_EVENT && e.payload.type === 'closed');

describe('guard decision broker (GUARD-005)', () => {
  it('sends the requesting window a decision request and resolves with its answer', async () => {
    const t = manualTimers();
    const broker = createGuardDecisionBroker({ newId: () => 'guard-1', setTimer: t.setTimer, clearTimer: t.clearTimer });
    const sender = fakeSender();
    const pending = broker.confirm(request(), { requestId: 'ask-1', sender });

    const [event] = requestEvents(sender);
    expect(event.payload).toMatchObject({
      type: 'request',
      requestId: 'guard-1',
      askRequestId: 'ask-1',
      provider: 'openrouter',
      model: 'vendor/model-test',
      requestKind: 'ask',
      decision: 'warn',
      reason: expect.stringContaining('email'),
      askBeforeEachRequest: false,
      choices: ['send_redacted', 'send_anyway', 'cancel'],
      timeoutMs: DEFAULT_DECISION_TIMEOUT_MS,
    });
    expect(event.payload.findings).toHaveLength(1);
    expect(event.payload.findings[0]).toMatchObject({ tier: 'pii', rule: 'email', action: 'warn', excerpt: EMAIL, message: 1 });
    expect(event.payload.redactedPreview).toEqual(REDACTED.map(({ role, content }) => ({ role, content })));
    expect(event.payload.payload).toBeNull(); // only with "ask before each request"
    expect(broker.pendingCount()).toBe(1);

    expect(broker.respond(sender, 'guard-1', 'send_redacted')).toBe(true);
    await expect(pending).resolves.toBe('send_redacted');
    expect(broker.pendingCount()).toBe(0);
    expect(t.timers.size).toBe(0);
    expect(closedEvents(sender).map((e) => e.payload)).toEqual([{ type: 'closed', requestId: 'guard-1', choice: 'send_redacted', reason: 'answered' }]);
  });

  it.each(['send_anyway', 'cancel'])('passes %s through', async (choice) => {
    const broker = createGuardDecisionBroker({ newId: () => 'g' });
    const sender = fakeSender();
    const pending = broker.confirm(request(), { requestId: 'ask-1', sender });
    broker.respond(sender, 'g', choice);
    await expect(pending).resolves.toBe(choice);
  });

  it('includes the full payload when "ask before each request" is on', async () => {
    const broker = createGuardDecisionBroker({ newId: () => 'g' });
    const sender = fakeSender();
    const pending = broker.confirm(request({ askBeforeEachRequest: true, decision: 'send', findings: [] }), { requestId: 'ask-1', sender });
    const [event] = requestEvents(sender);
    expect(event.payload.askBeforeEachRequest).toBe(true);
    expect(event.payload.payload).toEqual(ORIGINAL.map(({ role, content }) => ({ role, content })));
    broker.respond(sender, 'g', 'send_anyway');
    await pending;
  });

  it('gives every finding an in-context excerpt from the message it was found in', () => {
    const [f] = findingsInContext(FINDINGS, ORIGINAL);
    expect(f.context.before).toMatch(/return "$/);
    expect(f.context.after).toMatch(/^"; \/\/ the owner/);
    expect(f.context.match).toBe(EMAIL);
    expect(f.span).toEqual(FINDINGS[0].span);
  });

  it('never shows a nearby secret value in another finding’s context', () => {
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    const text = `const key = "${secret}"; const who = "${EMAIL}";`;
    const s = text.indexOf(secret);
    const e = text.indexOf(EMAIL);
    const findings = [
      { tier: 'secret', rule: 'aws-access-key-id', action: 'warn', span: { start: s, end: s + secret.length }, excerpt: 'AKIA••••••••••••MPLE', message: 0 },
      { tier: 'pii', rule: 'email', action: 'warn', span: { start: e, end: e + EMAIL.length }, excerpt: EMAIL, message: 0 },
    ];
    const out = findingsInContext(findings, [{ role: 'user', content: text }]);
    const all = JSON.stringify(out);
    expect(all).not.toContain(secret);
    expect(out[0].context.match).toBe('AKIA••••••••••••MPLE');
    expect(out[1].context.before).toContain('AKIA••••••••••••MPLE');
  });

  it('cancels on timeout and tells the window', async () => {
    const t = manualTimers();
    const broker = createGuardDecisionBroker({ newId: () => 'g', timeoutMs: 1000, setTimer: t.setTimer, clearTimer: t.clearTimer });
    const sender = fakeSender();
    const pending = broker.confirm(request(), { requestId: 'ask-1', sender });
    expect([...t.timers.values()][0].ms).toBe(1000);
    t.fireAll();
    await expect(pending).resolves.toBe('cancel');
    expect(closedEvents(sender)[0].payload).toMatchObject({ requestId: 'g', choice: 'cancel', reason: 'timeout' });
    expect(broker.respond(sender, 'g', 'send_anyway')).toBe(false);
  });

  it('cancels when the window closes', async () => {
    const broker = createGuardDecisionBroker({ newId: () => 'g' });
    const sender = fakeSender();
    const pending = broker.confirm(request(), { requestId: 'ask-1', sender });
    sender.destroy();
    await expect(pending).resolves.toBe('cancel');
    expect(broker.pendingCount()).toBe(0);
  });

  it('cancels at once without a usable window, sending nothing', async () => {
    const broker = createGuardDecisionBroker({ newId: () => 'g' });
    await expect(broker.confirm(request(), { requestId: 'ask-1', sender: null })).resolves.toBe('cancel');
    const gone = fakeSender();
    gone.destroyed = true;
    await expect(broker.confirm(request(), { requestId: 'ask-1', sender: gone })).resolves.toBe('cancel');
    expect(gone.send).not.toHaveBeenCalled();
    expect(broker.pendingCount()).toBe(0);
  });

  it('cancels when the Ask is aborted', async () => {
    const broker = createGuardDecisionBroker({ newId: () => 'g' });
    const sender = fakeSender();
    const controller = new AbortController();
    const pending = broker.confirm(request({ signal: controller.signal }), { requestId: 'ask-1', sender });
    controller.abort();
    await expect(pending).resolves.toBe('cancel');
    expect(closedEvents(sender)[0].payload.reason).toBe('cancelled');
  });

  it('accepts an answer only from the window that was asked, and only a known choice', async () => {
    const broker = createGuardDecisionBroker({ newId: () => 'g' });
    const sender = fakeSender(1);
    const other = fakeSender(2);
    const pending = broker.confirm(request(), { requestId: 'ask-1', sender });
    expect(broker.respond(other, 'g', 'send_anyway')).toBe(false);
    expect(broker.respond(sender, 'g', 'send_everything')).toBe(false);
    expect(broker.respond(sender, 'nope', 'send_anyway')).toBe(false);
    expect(broker.pendingCount()).toBe(1);
    expect(broker.respond(sender, 'g', 'cancel')).toBe(true);
    await expect(pending).resolves.toBe('cancel');
  });

  it('dispose cancels every pending decision', async () => {
    let n = 0;
    const broker = createGuardDecisionBroker({ newId: () => `g${++n}` });
    const a = broker.confirm(request(), { requestId: 'ask-1', sender: fakeSender(1) });
    const b = broker.confirm(request(), { requestId: 'ask-2', sender: fakeSender(2) });
    broker.dispose();
    await expect(Promise.all([a, b])).resolves.toEqual(['cancel', 'cancel']);
  });

  it('never puts the signal or other main-only fields in the event', () => {
    const broker = createGuardDecisionBroker({ newId: () => 'g' });
    const sender = fakeSender();
    broker.confirm(request({ signal: new AbortController().signal }), { requestId: 'ask-1', sender });
    const [event] = requestEvents(sender);
    expect(event.payload).not.toHaveProperty('signal');
    expect(event.payload).not.toHaveProperty('originalMessages');
    expect(event.payload).not.toHaveProperty('messages');
    broker.dispose();
  });
});
