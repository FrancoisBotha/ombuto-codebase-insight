// LCLI-004: the optional local-LLM guard tier (FR-085, FR-086). The active
// local provider (embedded by default, or loopback Ollama) classifies the
// outbound payload; its findings merge with the deterministic ones and go
// through the same decision path in guardedSend. Any failure blocks the
// request (fail closed) and is logged 'failed_closed'. The local provider is
// stubbed throughout.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createGuardedSend, GUARD_ERROR_CODES } from '../../../../../src/main/ai/guard/guardedSend.js';
import {
  LLM_GUARD_PROMPT,
  LLM_GUARD_RULES,
  LLM_GUARD_FAILURES,
  parseLlmGuardResponse,
  runLlmGuard,
  createLocalGuardProviderResolver,
} from '../../../../../src/main/ai/guard/llmGuard.js';
import { createGuardSettingsStore, DEFAULT_LLM_TIER_ACTION } from '../../../../../src/main/settings/guardSettingsStore.js';
import { createProviderSettingsStore } from '../../../../../src/main/settings/providerSettingsStore.js';
import { createGenerationStream, ProviderError } from '../../../../../src/main/ai/providers/provider.js';
import { makeTempDb } from '../../queries/seedInsightDb.js';
import { remoteSetup, guardLogRows, drain, memoryStore, strings } from './guardedSendHarness.js';

const SYSTEM = 'You answer questions about a codebase. Cite [path:start-end].';
const FLAGGED = 'Project Bluebird acquisition of Contoso closes in March';
const USER = `--- docs/plan.md:1-2\n# Plan\n${FLAGGED}.\nWhat does this module do?`;
const messages = () => [
  { role: 'system', content: SYSTEM },
  { role: 'user', content: USER },
];
const findingsJson = (list) => JSON.stringify({ findings: list });
const confidential = { rule: 'confidential', quote: FLAGGED, reason: 'mentions an unannounced deal' };

/** A stub local provider: answers `reply` (string or function) to generate(), optionally failing load(). */
function stubLocal({ reply = findingsJson([]), loadError = null, generateError = null, hang = false, cancelOnAbort = false } = {}) {
  const calls = [];
  const provider = {
    describe: () => ({ provider: 'embedded', model: 'guard-model', badge: 'Local · Embedded' }),
    load: vi.fn(async () => {
      if (loadError) throw loadError;
      return {};
    }),
    generate: vi.fn((request) => {
      calls.push(request);
      return createGenerationStream(async (push) => {
        if (generateError) throw generateError;
        if (hang) {
          await new Promise((resolve) => {
            if (cancelOnAbort) request.signal?.addEventListener('abort', resolve, { once: true });
          });
          return { provider: 'embedded', model: 'guard-model', text: '', cancelled: true, tokenCount: 0 };
        }
        const text = typeof reply === 'function' ? reply(request) : reply;
        push(text);
        return { provider: 'embedded', model: 'guard-model', text, cancelled: false };
      });
    }),
  };
  return { provider, calls };
}

describe('guard settings: the local-LLM tier', () => {
  it('defaults to off, keeps getGuardSettings unchanged, and validates updates', () => {
    const store = memoryStore();
    const s = createGuardSettingsStore({ store });
    expect(s.getLlmTierSettings()).toEqual({
      llmTierEnabled: false,
      llmTierAction: DEFAULT_LLM_TIER_ACTION,
      llmTierProvider: null,
      llmTierModel: null,
      llmTierLastLatencyMs: null,
    });
    expect(['off', 'warn', 'redact', 'block']).toContain(DEFAULT_LLM_TIER_ACTION);
    expect(Object.keys(s.getGuardSettings()).sort()).toEqual(['actions', 'denyPaths', 'denyTerms', 'keepFullSentText']);

    expect(s.setLlmTierSettings({ llmTierEnabled: true, llmTierAction: 'block', llmTierProvider: 'ollama', llmTierModel: 'llama-guard3' })).toMatchObject({
      llmTierEnabled: true,
      llmTierAction: 'block',
      llmTierProvider: 'ollama',
      llmTierModel: 'llama-guard3',
    });
    expect(() => s.setLlmTierSettings({ llmTierAction: 'nope' })).toThrow(TypeError);
    expect(() => s.setLlmTierSettings({ llmTierEnabled: 'yes' })).toThrow(TypeError);
    expect(() => s.setLlmTierSettings({ llmTierProvider: 'openrouter' })).toThrow(TypeError);
    expect(() => s.setLlmTierSettings({ llmTierModel: 42 })).toThrow(TypeError);
    // nothing changed by the rejected updates
    expect(s.getLlmTierSettings().llmTierAction).toBe('block');
    expect(s.setLlmTierSettings({ llmTierProvider: null, llmTierModel: '' })).toMatchObject({ llmTierProvider: null, llmTierModel: null });
  });

  it('falls back to defaults on corrupt stored values', () => {
    const s = createGuardSettingsStore({
      store: memoryStore({ llmTierEnabled: 'true', llmTierAction: 'explode', llmTierProvider: 'cloud', llmTierModel: 7, llmTierLastLatencyMs: -3 }),
    });
    expect(s.getLlmTierSettings()).toEqual({
      llmTierEnabled: false,
      llmTierAction: DEFAULT_LLM_TIER_ACTION,
      llmTierProvider: null,
      llmTierModel: null,
      llmTierLastLatencyMs: null,
    });
  });

  it('persists the last measured latency', () => {
    const s = createGuardSettingsStore({ store: memoryStore() });
    expect(s.setLlmTierLastLatencyMs(412.6)).toBe(413);
    expect(s.getLlmTierSettings().llmTierLastLatencyMs).toBe(413);
    expect(() => s.setLlmTierLastLatencyMs(-1)).toThrow(TypeError);
  });
});

describe('guard/llmGuard: prompt and response parsing', () => {
  it('has a fixed classification prompt that asks for strict JSON findings', () => {
    expect(typeof LLM_GUARD_PROMPT).toBe('string');
    expect(LLM_GUARD_PROMPT).toMatch(/JSON/);
    for (const rule of LLM_GUARD_RULES) expect(LLM_GUARD_PROMPT).toContain(rule);
  });

  it('turns each finding into {tier, rule, action, span, message} with no flagged text', () => {
    const msgs = messages();
    const findings = parseLlmGuardResponse(findingsJson([confidential]), msgs, 'warn');
    const start = USER.indexOf(FLAGGED);
    expect(findings).toEqual([{ tier: 'llm', rule: 'confidential', action: 'warn', span: { start, end: start + FLAGGED.length }, message: 1 }]);
    expect(JSON.stringify(findings)).not.toContain('Bluebird');
    expect(JSON.stringify(findings)).not.toContain('unannounced');
  });

  it('accepts an empty findings list and a fenced JSON block', () => {
    expect(parseLlmGuardResponse(findingsJson([]), messages(), 'block')).toEqual([]);
    expect(parseLlmGuardResponse('```json\n{"findings": []}\n```', messages(), 'block')).toEqual([]);
  });

  it.each([
    ['not JSON', 'Looks fine to me.'],
    ['no findings array', '{"ok": true}'],
    ['an unknown rule', findingsJson([{ ...confidential, rule: 'spicy' }])],
    ['a quote missing from the payload', findingsJson([{ ...confidential, quote: 'not in the payload at all' }])],
    ['an empty quote', findingsJson([{ ...confidential, quote: '' }])],
    ['a non-object finding', findingsJson(['oops'])],
  ])('rejects %s as invalid', (_label, text) => {
    let err;
    try {
      parseLlmGuardResponse(text, messages(), 'warn');
    } catch (e) {
      err = e;
    }
    expect(err).toBeDefined();
    expect(err.failure).toBe(LLM_GUARD_FAILURES.INVALID_RESULT);
    expect(strings(err).join('\n')).not.toContain('Bluebird');
  });

  it('runLlmGuard sends the fixed prompt plus the payload, with a JSON format, and measures latency', async () => {
    const { provider, calls } = stubLocal({ reply: findingsJson([confidential]) });
    let t = 1000;
    const out = await runLlmGuard({ provider, messages: messages(), action: 'block', clock: () => (t += 250) });
    expect(calls).toHaveLength(1);
    expect(calls[0].messages[0]).toEqual({ role: 'system', content: LLM_GUARD_PROMPT });
    expect(calls[0].messages[1].content).toContain(USER);
    expect(calls[0].messages[1].content).toContain(SYSTEM);
    expect(calls[0].format).toBeTruthy();
    expect(calls[0].format).not.toBe('text');
    expect(calls[0].stream).toBe(false);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].action).toBe('block');
    expect(out.latencyMs).toBeGreaterThan(0);
  });
});

describe('guard/llmGuard: the local provider resolver', () => {
  const providerSettingsWith = (endpoint, model = 'qwen-local') => {
    const p = createProviderSettingsStore({ store: memoryStore() });
    p.setActiveProvider('openrouter');
    p.setOllamaEndpoint(endpoint);
    if (model) p.setOllamaModel(model);
    return p;
  };

  it('uses the embedded provider by default, with the model override', async () => {
    const embedded = { describe: () => ({ provider: 'embedded', model: 'm' }), load: vi.fn(async () => ({})), generate: vi.fn(() => createGenerationStream(async () => ({ text: '' }))) };
    const resolve = createLocalGuardProviderResolver({ embedded, providerSettings: providerSettingsWith('http://127.0.0.1:11434') });
    const p = resolve({ provider: null, model: null });
    await p.load();
    expect(embedded.load).toHaveBeenCalled();
    const q = resolve({ provider: 'embedded', model: 'qwen-guard' });
    await q.load();
    expect(embedded.load).toHaveBeenLastCalledWith({ modelId: 'qwen-guard' });
    await drain(q.generate({ messages: [] }));
    expect(embedded.generate.mock.calls.at(-1)[0].modelId).toBe('qwen-guard');
  });

  it('builds a loopback Ollama provider with the model override', () => {
    const createOllama = vi.fn((opts) => ({ opts, describe: () => ({ provider: 'ollama', model: opts.getConfig().model }), generate: vi.fn() }));
    const resolve = createLocalGuardProviderResolver({ embedded: null, providerSettings: providerSettingsWith('http://127.0.0.1:11434'), createOllama });
    const p = resolve({ provider: 'ollama', model: 'llama-guard3' });
    expect(p.describe().model).toBe('llama-guard3');
    expect(createOllama.mock.calls[0][0].allowRemote).not.toBe(true);
    expect(resolve({ provider: 'ollama', model: null }).describe().model).toBe('qwen-local');
  });

  it('refuses a non-loopback Ollama endpoint', () => {
    const resolve = createLocalGuardProviderResolver({ embedded: null, providerSettings: providerSettingsWith('http://10.1.2.3:11434'), createOllama: vi.fn() });
    let err;
    try {
      resolve({ provider: 'ollama', model: null });
    } catch (e) {
      err = e;
    }
    expect(err?.failure).toBe(LLM_GUARD_FAILURES.UNREACHABLE);
  });
});

describe('guardedSend with the local-LLM tier', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  const build = ({ llm = {}, local, guard = {}, sendOpts = {}, ...opts } = {}) => {
    const env = remoteSetup({ guard, ...opts });
    if (Object.keys(llm).length) env.guardSettings.setLlmTierSettings(llm);
    const stub = local ?? stubLocal();
    const resolveLocalGuardProvider = vi.fn(() => stub.provider);
    const guarded = createGuardedSend({
      providerSettings: env.providerSettings,
      keyStore: env.keyStore,
      guardSettings: env.guardSettings,
      fetch: env.fetch,
      now: () => 1_800_000_000,
      resolveLocalGuardProvider,
      ...sendOpts,
    });
    return { ...env, guarded, stub, resolveLocalGuardProvider };
  };

  it('tier off (the default): the local provider is never called and the request is sent', async () => {
    const env = build();
    const { result } = await drain(env.guarded.providerFor({ db }).generate({ messages: messages() }));
    expect(env.resolveLocalGuardProvider).not.toHaveBeenCalled();
    expect(env.stub.provider.generate).not.toHaveBeenCalled();
    expect(result.guardAction).toBe('sent');
    expect(env.requests).toHaveLength(1);
  });

  it('enabled with action off: no call either', async () => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'off' } });
    await drain(env.guarded.providerFor({ db }).generate({ messages: messages() }));
    expect(env.stub.provider.generate).not.toHaveBeenCalled();
    expect(env.requests).toHaveLength(1);
  });

  it('passes the configured provider/model override to the resolver', async () => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'warn', llmTierProvider: 'ollama', llmTierModel: 'llama-guard3' } });
    await drain(env.guarded.providerFor({ db }).generate({ messages: messages() }));
    expect(env.resolveLocalGuardProvider).toHaveBeenCalledWith({ provider: 'ollama', model: 'llama-guard3' });
  });

  it('no findings: sent unchanged, latency measured and persisted', async () => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'block' } });
    const { result } = await drain(env.guarded.providerFor({ db }).generate({ messages: messages() }));
    expect(env.stub.provider.generate).toHaveBeenCalledTimes(1);
    expect(result.guardAction).toBe('sent');
    expect(Number.isFinite(result.guardLatencyMs)).toBe(true);
    expect(env.guardSettings.getLlmTierSettings().llmTierLastLatencyMs).toBe(Math.round(result.guardLatencyMs));
    expect(env.requests[0].body.messages[1].content).toBe(USER);
  });

  it('block: the request is refused with guard_blocked and logged blocked with the llm finding', async () => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'block' }, local: stubLocal({ reply: findingsJson([confidential]) }) });
    const err = await env.guarded
      .providerFor({ db })
      .generate({ messages: messages() })
      .result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(GUARD_ERROR_CODES.BLOCKED);
    expect(err.message).toMatch(/local-LLM guard/);
    expect(env.requests).toHaveLength(0);
    const [row] = guardLogRows(db);
    expect(row.action).toBe('blocked');
    expect(JSON.parse(row.findings)).toEqual([
      { tier: 'llm', rule: 'confidential', action: 'block', span: { start: USER.indexOf(FLAGGED), end: USER.indexOf(FLAGGED) + FLAGGED.length }, message: 1 },
    ]);
    expect(JSON.stringify(row)).not.toContain('Bluebird');
    expect(strings(err).join('\n')).not.toContain('Bluebird');
  });

  it('redact: the flagged span is replaced before sending and the row is redacted', async () => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'redact' }, local: stubLocal({ reply: findingsJson([confidential]) }) });
    const { result } = await drain(env.guarded.providerFor({ db }).generate({ messages: messages() }));
    expect(result.guardAction).toBe('redacted');
    const sent = JSON.stringify(env.requests[0].body);
    expect(sent).not.toContain('Bluebird');
    expect(sent).toContain('[REDACTED:confidential]');
    const [row] = guardLogRows(db);
    expect(row.action).toBe('redacted');
    expect(JSON.stringify(row)).not.toContain('Bluebird');
  });

  it('warn: asks the confirm callback, then sends anyway and logs warned_sent', async () => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'warn' }, local: stubLocal({ reply: findingsJson([confidential]) }) });
    const confirm = vi.fn(async () => 'send_anyway');
    const { result } = await drain(env.guarded.providerFor({ db, confirm }).generate({ messages: messages() }));
    expect(confirm).toHaveBeenCalledTimes(1);
    const request = confirm.mock.calls[0][0];
    expect(request.decision).toBe('warn');
    expect(request.findings.some((f) => f.tier === 'llm')).toBe(true);
    expect(JSON.stringify(request.redactedMessages)).not.toContain('Bluebird');
    expect(result.guardAction).toBe('warned_sent');
    expect(env.requests[0].body.messages[1].content).toBe(USER);
    expect(guardLogRows(db)[0].action).toBe('warned_sent');
  });

  it('merges with deterministic findings: the strongest action wins', async () => {
    const env = build({
      llm: { llmTierEnabled: true, llmTierAction: 'redact' },
      guard: { denyTerms: ['Contoso'], guardActions: { secrets: 'redact', pii: 'warn', denyList: 'block' } },
      local: stubLocal({ reply: findingsJson([confidential]) }),
    });
    const err = await env.guarded
      .providerFor({ db })
      .generate({ messages: messages() })
      .result.catch((e) => e);
    expect(err.code).toBe(GUARD_ERROR_CODES.BLOCKED);
    const [row] = guardLogRows(db);
    const tiers = JSON.parse(row.findings).map((f) => f.tier).sort();
    expect(tiers).toEqual(['denyList', 'llm']);
  });

  it.each(['ask', 'explain', 'summary'])('applies to %s requests', async (requestKind) => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'block' }, local: stubLocal({ reply: findingsJson([confidential]) }) });
    const err = await env.guarded
      .providerFor({ db, requestKind })
      .generate({ messages: messages() })
      .result.catch((e) => e);
    expect(err.code).toBe(GUARD_ERROR_CODES.BLOCKED);
    expect(guardLogRows(db)[0].request_kind).toBe(requestKind);
  });

  const failClosedCases = [
    [
      'the model is not downloaded',
      LLM_GUARD_FAILURES.NOT_DOWNLOADED,
      () => stubLocal({ loadError: new ProviderError('model not downloaded', { code: 'model_not_downloaded', provider: 'embedded' }) }),
      {},
    ],
    ['the model fails to load', LLM_GUARD_FAILURES.LOAD_FAILED, () => stubLocal({ loadError: new Error('llama.cpp: failed to mmap') }), {}],
    [
      'Ollama is unreachable',
      LLM_GUARD_FAILURES.UNREACHABLE,
      () => stubLocal({ generateError: new ProviderError("Ollama isn't responding at http://127.0.0.1:11434.", { code: 'not_reachable', provider: 'ollama' }) }),
      {},
    ],
    ['the call times out', LLM_GUARD_FAILURES.TIMEOUT, () => stubLocal({ hang: true }), { llmGuardTimeoutMs: 20 }],
    ['the call times out (provider honours abort)', LLM_GUARD_FAILURES.TIMEOUT, () => stubLocal({ hang: true, cancelOnAbort: true }), { llmGuardTimeoutMs: 20 }],
    ['the result is invalid', LLM_GUARD_FAILURES.INVALID_RESULT, () => stubLocal({ reply: `Sure! I found "${FLAGGED}".` }), {}],
  ];

  it.each(failClosedCases)('fails closed when %s', async (_label, failure, makeLocal, sendOpts) => {
    const env = build({ llm: { llmTierEnabled: true, llmTierAction: 'warn' }, local: makeLocal(), sendOpts });
    const confirm = vi.fn(async () => 'send_anyway');
    const err = await env.guarded
      .providerFor({ db, confirm })
      .generate({ messages: messages() })
      .result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(GUARD_ERROR_CODES.FAILED_CLOSED);
    expect(err.guardFailure).toBe(failure);
    expect(typeof err.reason).toBe('string');
    expect(err.reason.length).toBeGreaterThan(10);
    expect(err.message).toBe(err.reason);
    expect(confirm).not.toHaveBeenCalled();
    expect(env.requests).toHaveLength(0);
    const rows = guardLogRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('failed_closed');
    expect(rows[0].id).toBe(err.guardLogId);
    expect(JSON.stringify(rows)).not.toContain('Bluebird');
    expect(strings(err).join('\n')).not.toContain('Bluebird');
  });

  it('fails closed when no local provider can be resolved', async () => {
    const env = build({
      llm: { llmTierEnabled: true, llmTierAction: 'block' },
      sendOpts: {
        resolveLocalGuardProvider: () => {
          throw new Error('no provider');
        },
      },
    });
    const err = await env.guarded
      .providerFor({ db })
      .generate({ messages: messages() })
      .result.catch((e) => e);
    expect(err.code).toBe(GUARD_ERROR_CODES.FAILED_CLOSED);
    expect(guardLogRows(db)[0].action).toBe('failed_closed');
  });

  it('flagged text is never stored, even with "Keep full sent text" on when the request is blocked', async () => {
    const env = build({
      llm: { llmTierEnabled: true, llmTierAction: 'block' },
      guard: { keepFullSentText: true },
      local: stubLocal({ reply: findingsJson([confidential]) }),
    });
    await env.guarded.providerFor({ db }).generate({ messages: messages() }).result.catch(() => {});
    const rows = guardLogRows(db);
    expect(rows[0].sent_text).toBeNull();
    expect(JSON.stringify(rows)).not.toContain('Bluebird');
    expect(JSON.stringify(env.guardStore.data)).not.toContain('Bluebird');
  });
});
