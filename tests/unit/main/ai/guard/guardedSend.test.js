// GUARD-004: the single guarded send path (FR-071 to FR-073). Every remote
// provider call goes through guardedSend: it runs the GUARD-001 guard over the
// whole outgoing payload, asks for a decision when needed, writes one
// guard_log row and only then calls the (stubbed) client.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import {
  createGuardedSend,
  serializePayload,
  GUARD_LOG_ACTIONS,
  CONFIRM_CHOICES,
  isGuardedProvider,
} from '../../../../../src/main/ai/guard/guardedSend.js';
import { makeTempDb } from '../../queries/seedInsightDb.js';
import * as cases from '../../../../fixtures/secrets/secretCases.js';
import { remoteSetup, guardLogRows, drain } from './guardedSendHarness.js';

const SYSTEM = 'You answer questions about a codebase. Cite [path:start-end].';
const codeWith = (secret) => `--- src/config.js:1-3\nexport const config = {\n  awsKey: "${secret}",\n};`;
const messagesWith = (userContent) => [
  { role: 'system', content: SYSTEM },
  { role: 'user', content: userContent },
];
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

describe('guard/guardedSend', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  const build = (opts = {}, sendOpts = {}) => {
    const env = remoteSetup(opts);
    const guarded = createGuardedSend({
      providerSettings: env.providerSettings,
      keyStore: env.keyStore,
      guardSettings: env.guardSettings,
      fetch: env.fetch,
      now: () => 1_800_000_000,
      ...sendOpts,
    });
    return { ...env, guarded };
  };

  it('exposes the guard_log actions and the confirm choices', () => {
    expect(Object.values(GUARD_LOG_ACTIONS).sort()).toEqual(
      ['blocked', 'bypassed', 'cancelled', 'failed', 'failed_closed', 'redacted', 'sent', 'warned_sent'].sort(),
    );
    expect(CONFIRM_CHOICES).toEqual(['send_redacted', 'send_anyway', 'cancel']);
  });

  it('is inactive for local providers and returns no provider', () => {
    const env = build();
    env.providerSettings.setActiveProvider('embedded');
    expect(env.guarded.isRemoteActive()).toBe(false);
    expect(env.guarded.providerFor({ db })).toBeNull();
    env.providerSettings.setActiveProvider('ollama');
    env.providerSettings.setOllamaEndpoint('http://127.0.0.1:11434');
    expect(env.guarded.isRemoteActive()).toBe(false);
    expect(env.guarded.providerFor({ db })).toBeNull();
  });

  it.each(['openrouter', 'anthropic', 'openai', 'ollama'])('wraps the %s client: remote, guarded, describe() without the key', (provider) => {
    const env = build({ provider });
    expect(env.guarded.isRemoteActive()).toBe(true);
    const p = env.guarded.providerFor({ db });
    expect(isGuardedProvider(p)).toBe(true);
    const d = p.describe();
    expect(d.remote).toBe(true);
    expect(d.provider).toBe(provider);
    expect(d.guarded).toBe(true);
    expect(env.guarded.describe()).toEqual(d);
  });

  it('sends a clean payload unchanged and logs action sent with the hash and bytes of what was sent', async () => {
    const env = build({ reply: 'Fine.' });
    const messages = messagesWith('What does main.js do?');
    const { tokens, result } = await drain(env.guarded.providerFor({ db }).generate({ messages }));
    expect(tokens.join('')).toBe('Fine.');
    expect(env.requests).toHaveLength(1);
    expect(env.requests[0].body.messages).toEqual(messages);

    const rows = guardLogRows(db);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      created_at: 1_800_000_000,
      provider: 'openrouter',
      model: 'vendor/model-test',
      request_kind: 'ask',
      action: 'sent',
      sent_text: null,
    });
    const payload = serializePayload(messages);
    expect(row.payload_sha256).toBe(sha256(payload));
    expect(row.payload_bytes).toBe(Buffer.byteLength(payload, 'utf8'));
    expect(JSON.parse(row.findings)).toEqual([]);
    expect(result.guardLogId).toBe(row.id);
    expect(result.guardAction).toBe('sent');
  });

  it('checks the system and the user message (incl. retrieved code) before any network call', async () => {
    const runGuard = vi.fn((text) => ({ decision: 'send', reason: '', findings: [], redactedText: text, allRedactedText: text }));
    const env = build({}, { runGuard });
    let callsBeforeFetch = null;
    const fetch = env.fetch;
    const guarded = createGuardedSend({
      providerSettings: env.providerSettings,
      keyStore: env.keyStore,
      guardSettings: env.guardSettings,
      runGuard,
      fetch: (...args) => {
        callsBeforeFetch = runGuard.mock.calls.map((c) => c[0]);
        return fetch(...args);
      },
    });
    const code = codeWith('nothing secret');
    await drain(guarded.providerFor({ db }).generate({ messages: messagesWith(code) }));
    expect(callsBeforeFetch).toEqual(expect.arrayContaining([SYSTEM, code]));
  });

  it('redact: sends the redacted payload, never the secret, and logs redacted findings without the value', async () => {
    const env = build();
    const messages = messagesWith(codeWith(cases.AWS_ACCESS_KEY));
    const { result } = await drain(env.guarded.providerFor({ db }).generate({ messages }));
    const sentBody = JSON.stringify(env.requests[0].body);
    expect(sentBody).not.toContain(cases.AWS_ACCESS_KEY);
    expect(sentBody).toContain('[REDACTED:secret]');

    const [row] = guardLogRows(db);
    expect(row.action).toBe('redacted');
    const sentMessages = env.requests[0].body.messages;
    expect(row.payload_sha256).toBe(sha256(serializePayload(sentMessages)));
    const findings = JSON.parse(row.findings);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ tier: 'secret', rule: 'aws-access-key-id', action: 'redact', message: 1 });
    expect(findings[0].span).toEqual({ start: expect.any(Number), end: expect.any(Number) });
    expect(JSON.stringify(row)).not.toContain(cases.AWS_ACCESS_KEY);
    expect(result.guardAction).toBe('redacted');
  });

  it('block: refuses with the reason, makes no network call, and logs blocked', async () => {
    const env = build({ guard: { denyTerms: ['Project Falcon'] } });
    const stream = env.guarded.providerFor({ db }).generate({ messages: messagesWith('How does Project Falcon log in?') });
    const err = await stream.result.catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('guard_blocked');
    expect(err.message).toMatch(/Blocked, not sent/);
    expect(env.requests).toHaveLength(0);
    const [row] = guardLogRows(db);
    expect(row.action).toBe('blocked');
    expect(row.sent_text).toBeNull();
    expect(err.guardLogId).toBe(row.id);
  });

  describe('warn and "ask before each request" await the confirm callback', () => {
    const EMAIL = 'jane.doe@example.org';
    const warnMessages = () => messagesWith(`Who owns this? Contact ${EMAIL}`);

    it('awaits confirm before sending and passes the findings and both payloads', async () => {
      const env = build();
      let resolve;
      const confirm = vi.fn(() => new Promise((r) => (resolve = r)));
      const stream = env.guarded.providerFor({ db, confirm }).generate({ messages: warnMessages() });
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(env.requests).toHaveLength(0);
      const req = confirm.mock.calls[0][0];
      expect(req.decision).toBe('warn');
      expect(req.provider).toBe('openrouter');
      expect(req.requestKind).toBe('ask');
      expect(req.findings[0]).toMatchObject({ tier: 'pii', rule: 'email', excerpt: EMAIL, message: 1 });
      expect(JSON.stringify(req.messages)).toContain(EMAIL);
      expect(JSON.stringify(req.redactedMessages)).not.toContain(EMAIL);
      resolve('send_anyway');
      await drain(stream);
      expect(env.requests).toHaveLength(1);
    });

    it('send_redacted sends every flagged span redacted and logs redacted', async () => {
      const env = build();
      await drain(env.guarded.providerFor({ db, confirm: async () => 'send_redacted' }).generate({ messages: warnMessages() }));
      expect(JSON.stringify(env.requests[0].body)).not.toContain(EMAIL);
      expect(guardLogRows(db)[0].action).toBe('redacted');
    });

    it('send_anyway sends the warned spans and logs warned_sent', async () => {
      const env = build();
      await drain(env.guarded.providerFor({ db, confirm: async () => 'send_anyway' }).generate({ messages: warnMessages() }));
      expect(JSON.stringify(env.requests[0].body)).toContain(EMAIL);
      expect(guardLogRows(db)[0].action).toBe('warned_sent');
    });

    it('send_anyway still redacts the redact-action findings', async () => {
      const env = build();
      const messages = messagesWith(`${codeWith(cases.AWS_ACCESS_KEY)}\nmail ${EMAIL}`);
      await drain(env.guarded.providerFor({ db, confirm: async () => 'send_anyway' }).generate({ messages }));
      const body = JSON.stringify(env.requests[0].body);
      expect(body).toContain(EMAIL);
      expect(body).not.toContain(cases.AWS_ACCESS_KEY);
      expect(guardLogRows(db)[0].action).toBe('warned_sent');
    });

    it('cancel sends nothing, logs cancelled and resolves as cancelled', async () => {
      const env = build();
      const { result } = await drain(env.guarded.providerFor({ db, confirm: async () => 'cancel' }).generate({ messages: warnMessages() }));
      expect(result.cancelled).toBe(true);
      expect(env.requests).toHaveLength(0);
      const [row] = guardLogRows(db);
      expect(row.action).toBe('cancelled');
      expect(result.guardLogId).toBe(row.id);
    });

    it('with no confirm callback a warn is not sent (cancelled)', async () => {
      const env = build();
      const { result } = await drain(env.guarded.providerFor({ db }).generate({ messages: warnMessages() }));
      expect(result.cancelled).toBe(true);
      expect(env.requests).toHaveLength(0);
      expect(guardLogRows(db)[0].action).toBe('cancelled');
    });

    it('"ask before each request" (Direct API) asks even for a clean payload', async () => {
      const env = build({ provider: 'anthropic' });
      env.providerSettings.setAskBeforeEachRequest(true);
      const confirm = vi.fn(async () => 'cancel');
      await drain(env.guarded.providerFor({ db, confirm }).generate({ messages: messagesWith('What does main.js do?') }));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0]).toMatchObject({ decision: 'send', askBeforeEachRequest: true });
      expect(env.requests).toHaveLength(0);

      confirm.mockImplementation(async () => 'send_anyway');
      await drain(env.guarded.providerFor({ db, confirm }).generate({ messages: messagesWith('What does main.js do?') }));
      expect(env.requests).toHaveLength(1);
      expect(guardLogRows(db).map((r) => r.action)).toEqual(['cancelled', 'sent']);
    });
  });

  it('keeps the full sent text only when "Keep full sent text" is on', async () => {
    const env = build();
    const messages = messagesWith(codeWith(cases.AWS_ACCESS_KEY));
    await drain(env.guarded.providerFor({ db }).generate({ messages }));
    env.guardSettings.setKeepFullSentText(true);
    await drain(env.guarded.providerFor({ db }).generate({ messages }));
    const [off, on] = guardLogRows(db);
    expect(off.sent_text).toBeNull();
    expect(on.sent_text).toBe(serializePayload(env.requests[1].body.messages));
    expect(on.sent_text).toContain('[REDACTED:secret]');
    expect(on.sent_text).not.toContain(cases.AWS_ACCESS_KEY);
  });

  it('fails closed when the guard throws: nothing is sent and action is failed_closed', async () => {
    const env = build(
      {},
      {
        runGuard: () => {
          throw new Error('guard exploded');
        },
      },
    );
    const err = await env.guarded
      .providerFor({ db })
      .generate({ messages: messagesWith('hello') })
      .result.catch((e) => e);
    expect(err.code).toBe('guard_failed_closed');
    expect(env.requests).toHaveLength(0);
    expect(guardLogRows(db).map((r) => r.action)).toEqual(['failed_closed']);
  });

  it('fails closed when the guard settings cannot be read', async () => {
    const env = build();
    env.guardSettings.getGuardSettings = () => {
      throw new Error('corrupt');
    };
    const err = await env.guarded.providerFor({ db }).generate({ messages: messagesWith('hello') }).result.catch((e) => e);
    expect(err.code).toBe('guard_failed_closed');
    expect(env.requests).toHaveLength(0);
    expect(guardLogRows(db)[0].action).toBe('failed_closed');
  });

  it('does not send when guard_log cannot be written', async () => {
    const env = build();
    db.exec('DROP TABLE guard_log');
    const err = await env.guarded.providerFor({ db }).generate({ messages: messagesWith('hello') }).result.catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(env.requests).toHaveLength(0);
  });

  it('logs failed when the provider request fails', async () => {
    const env = build({ respond: () => ({ status: 500, body: 'boom' }) });
    const err = await env.guarded.providerFor({ db }).generate({ messages: messagesWith('hello') }).result.catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(env.requests).toHaveLength(1);
    const rows = guardLogRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('failed');
  });

  it('records the request kind it was created for', async () => {
    const env = build();
    await drain(env.guarded.providerFor({ db, requestKind: 'explain' }).generate({ messages: messagesWith('hello') }));
    expect(guardLogRows(db)[0].request_kind).toBe('explain');
  });

  it('guards a remote Ollama endpoint like any remote provider', async () => {
    const env = build({ provider: 'ollama', reply: 'Remote answer.' });
    const { tokens } = await drain(env.guarded.providerFor({ db }).generate({ messages: messagesWith(codeWith(cases.AWS_ACCESS_KEY)) }));
    expect(tokens.join('')).toBe('Remote answer.');
    expect(env.requests[0].url).toBe('http://10.1.2.3:11434/api/chat');
    expect(JSON.stringify(env.requests[0].body)).not.toContain(cases.AWS_ACCESS_KEY);
    expect(guardLogRows(db)[0]).toMatchObject({ provider: 'ollama', model: 'qwen-remote', action: 'redacted' });
  });
});
