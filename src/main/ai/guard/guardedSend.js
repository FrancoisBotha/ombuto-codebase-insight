// The single guarded send path (epic 11 GUARD-004, FR-071 to FR-073, NFR-019).
//
// This is the ONLY module that constructs the remote provider clients
// (OpenRouter, Anthropic, OpenAI, from ../providers/remote/internal.js), the
// local CLI providers (Claude Code, Codex, Gemini CLI, epic 13 LCLI-002: the
// CLI sends the prompt to its own provider, so it is remote) and an Ollama
// provider allowed to reach a non-loopback endpoint. Callers get a
// guarded wrapper that implements the provider interface
// (../providers/provider.js); every generate() call on it:
//
//   1. runs the GUARD-001 guard (./guard.js) over the full outgoing payload:
//      every message's content, system and user (so the retrieved code too);
//   1b. when the local-LLM guard tier is on (epic 13 LCLI-004, FR-085), has
//      the local provider (./llmGuard.js) classify the same payload; its
//      findings (tier 'llm') merge with the deterministic ones and take the
//      same decision path below. The check's latency is measured and the last
//      value persisted in the guard settings. Any failure of that check —
//      model not downloaded, load failure, Ollama unreachable, timeout,
//      invalid answer — fails closed (FR-086);
//   2. decides what to send: send unchanged, send redacted, refuse (block),
//      or — for a warn finding, or when the Direct API's "ask before each
//      request" is on — await the injected confirm callback, which returns
//      send_redacted | send_anyway | cancel. Without a callback nothing is
//      sent (cancelled);
//   3. writes exactly one guard_log row (./guardLog.js) with the provider,
//      model, request kind, SHA-256 and byte length of the payload actually
//      sent (for a request that was not sent: of the payload that was
//      checked), the findings and the action; the full sent text only when
//      "Keep full sent text" is on;
//   4. only then calls the client. A failed request updates the row's action
//      to 'failed'.
//
// Bypass mode (epic 13 LCLI-003, FR-084): when the active CLI provider's
// describe().bypass is true ("Let the CLI read the repo directly" is on), the
// guard is not used to check or alter the payload. The request writes exactly
// one guard_log row with action 'bypassed' and the SHA-256 and byte length of
// the payload sent unchanged (the full text only when "Keep full sent text"
// is on), then goes to the CLI, which is told the bypass state it was logged
// under (a CLI whose setting changed in between refuses to run). The row
// stays 'bypassed' if the CLI run then fails. If guard_log can't be written,
// nothing is sent.
//
// Fails closed: if the guard settings can't be read or the guard throws, the
// row is written with action failed_closed and nothing is sent. If guard_log
// can't be written, nothing is sent either.
//
// Local LLM only (epic 43 LOCLLM-001): while providerSettings.getLocalLlmOnly()
// is on, no remote client is built. providerFor, describe and supportsTools
// refuse (when the stored active provider is remote anyway, e.g. forced into
// the store), and listOpenRouterModels and testCli always refuse, with a
// ProviderError of code local_only. Nothing is fetched or spawned, and no
// guard_log row is written, since nothing was sent.
//
// Secrets (NFR-020): API keys stay inside the clients (read from the key
// store at call time, used only in request headers). Nothing here reads a key,
// logs, or stores flagged values: guard_log findings carry spans, never the
// matched text.
import crypto from 'node:crypto';
import { createGenerationStream, ProviderError } from '../providers/provider.js';
import { createOllamaProvider, isRemoteOllamaEndpoint } from '../providers/ollamaProvider.js';
import { createRemoteClient, listOpenRouterModels as listOpenRouterModelsInternal } from '../providers/remote/internal.js';
import { createCliProvider } from '../providers/cli/cliProvider.js';
import { isCliProviderId } from '../providers/cli/cliTemplates.js';
import { DIRECT_ACTIVE_PROVIDER, LOCAL_ONLY_ERROR_CODE } from '../../settings/providerSettingsStore.js';
import { runGuard as defaultRunGuard, DECISIONS, GUARD_ACTIONS, redactText } from './guard.js';
import { runLlmGuard, LlmGuardFailure, LLM_GUARD_FAILURES, DEFAULT_LLM_GUARD_TIMEOUT_MS } from './llmGuard.js';
import { insertGuardLog, setGuardLogAction } from './guardLog.js';
import { composePrompt } from '../prompts/promptRegistry.js';

/** guard_log.action values written here. */
export const GUARD_LOG_ACTIONS = Object.freeze({
  SENT: 'sent',
  REDACTED: 'redacted',
  WARNED_SENT: 'warned_sent',
  BLOCKED: 'blocked',
  CANCELLED: 'cancelled',
  FAILED: 'failed',
  FAILED_CLOSED: 'failed_closed',
  BYPASSED: 'bypassed',
});

/** What the confirm callback may answer. Anything else counts as cancel. */
export const CONFIRM_CHOICES = Object.freeze(['send_redacted', 'send_anyway', 'cancel']);

/** ProviderError codes raised by the guarded send path. */
export const GUARD_ERROR_CODES = Object.freeze({
  BLOCKED: 'guard_blocked',
  FAILED_CLOSED: 'guard_failed_closed',
});

/** The ProviderError code of a request "Local LLM only" refuses (epic 43). */
export { LOCAL_ONLY_ERROR_CODE };

/** The trivial prompt the Settings → Local CLI "Test" sends (LCLI-005): no code, no question, no repo data. */
export const CLI_TEST_PROMPT = composePrompt('cli.connectionTest')[0].content;

/** The longest a CLI test run may take, whatever the configured run timeout. */
export const CLI_TEST_TIMEOUT_MS = 60_000;

/** guard_log.request_kind values. */
export const REQUEST_KINDS = Object.freeze(['ask', 'explain', 'summary', 'diagram', 'help', 'tool', 'egress_audit']);

/** What guardText() decided for one text (an Investigate tool result, TOOLS-007). */
export const TEXT_GUARD_DECISIONS = Object.freeze({ SENT: 'sent', REDACTED: 'redacted', WITHHELD: 'withheld' });

const A = GUARD_LOG_ACTIONS;
const DECISION_RANK = Object.freeze({ send: 0, redact: 1, warn: 2, block: 3 });

/** Providers built here; the Ask graph refuses any other remote provider. */
const guardedProviders = new WeakSet();

/** True for a wrapper returned by providerFor(). */
export function isGuardedProvider(provider) {
  return provider !== null && typeof provider === 'object' && guardedProviders.has(provider);
}

/** The exact payload text that is hashed, measured and (optionally) kept: the messages as JSON. */
export function serializePayload(messages) {
  return JSON.stringify((messages ?? []).map((m) => ({ role: m.role, content: m.content })));
}

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

// Tool-call turns (TOOLS-006/007) keep their fields; the guard checks content only.
const TOOL_FIELDS = ['toolCalls', 'toolCallId', 'name'];

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((m) => {
    const out = { role: String(m?.role ?? 'user'), content: typeof m?.content === 'string' ? m.content : String(m?.content ?? '') };
    for (const key of TOOL_FIELDS) if (m?.[key] !== undefined) out[key] = m[key];
    return out;
  });
}

/** Runs the guard on every message; throws on anything unexpected so the caller fails closed. */
function checkMessages(messages, settings, guard) {
  let decision = 'send';
  const findings = [];
  const reasons = { block: [], warn: [] };
  const redacted = [];
  const allRedacted = [];
  messages.forEach((m, index) => {
    const r = guard(m.content, settings);
    if (!r || !DECISIONS.includes(r.decision) || typeof r.redactedText !== 'string' || typeof r.allRedactedText !== 'string' || !Array.isArray(r.findings)) {
      throw new Error('the guard returned an unexpected result');
    }
    if (DECISION_RANK[r.decision] > DECISION_RANK[decision]) decision = r.decision;
    if (r.decision === 'block' || r.decision === 'warn') reasons[r.decision].push(r.reason);
    for (const f of r.findings) findings.push({ ...f, message: index });
    redacted.push({ ...m, content: r.redactedText });
    allRedacted.push({ ...m, content: r.allRedactedText });
  });
  const reason =
    decision === 'block' || decision === 'warn'
      ? reasons[decision].filter(Boolean).join(' ')
      : decision === 'redact'
        ? 'Sent with redaction.'
        : 'No findings; the payload is sent unchanged.';
  return { decision, reason, findings, redacted, allRedacted };
}

/** The LLM tier settings when the tier should run (enabled, action not off), else null. */
function activeLlmTier(guardSettings) {
  if (typeof guardSettings.getLlmTierSettings !== 'function') return null;
  const tier = guardSettings.getLlmTierSettings();
  if (tier?.llmTierEnabled !== true) return null;
  if (!GUARD_ACTIONS.includes(tier.llmTierAction) || tier.llmTierAction === 'off') return null;
  return tier;
}

/** "1 confidential finding, 2 credential findings" for the LLM findings. */
function llmPhrase(findings) {
  const counts = new Map();
  for (const f of findings) counts.set(f.rule, (counts.get(f.rule) || 0) + 1);
  return [...counts].map(([rule, n]) => `${n} ${String(rule).replace(/_/g, ' ')} ${n === 1 ? 'finding' : 'findings'}`).join(', ');
}

/**
 * Merges the LLM tier's findings into the deterministic check: the redacted
 * payloads are rebuilt for the messages they touch, the decision is the
 * strongest action overall, and the reason names the LLM tier when it decided.
 */
function mergeLlmFindings(checked, original, llmFindings) {
  if (llmFindings.length === 0) return checked;
  const findings = [...checked.findings, ...llmFindings];
  const touched = new Set(llmFindings.map((f) => f.message));
  const rebuild = (list, pick) =>
    list.map((m, i) => (touched.has(i) ? { ...m, content: redactText(original[i].content, findings.filter((f) => f.message === i && pick(f))) } : m));
  const redacted = rebuild(checked.redacted, (f) => f.action === 'redact');
  const allRedacted = rebuild(checked.allRedacted, () => true);

  let decision = checked.decision;
  for (const f of llmFindings) if (DECISION_RANK[f.action] > DECISION_RANK[decision]) decision = f.action;
  const llmAction = llmFindings[0].action;
  let reason = checked.reason;
  if (decision === 'redact') {
    reason = 'Sent with redaction.';
  } else if (decision === llmAction) {
    const phrase = llmPhrase(llmFindings);
    const sentence =
      decision === 'block'
        ? `Blocked, not sent. The local-LLM guard flagged ${phrase}.`
        : `Needs your confirmation before sending. The local-LLM guard flagged ${phrase}.`;
    reason = [checked.decision === decision ? checked.reason : '', sentence].filter(Boolean).join(' ');
  }
  return { decision, reason, findings, redacted, allRedacted };
}

/** A finding as stored in guard_log: no excerpt, so no flagged value is ever stored. */
const logFinding = (f) => ({ tier: f.tier, rule: f.rule, action: f.action, span: f.span, message: f.message });

function guardedProvider({ client, db, guardSettings, requestKind, confirm, askBeforeEachRequest, now, guard, llm }) {
  const describeClient = () => ({ ...client.describe(), guarded: true });

  const provider = {
    describe: describeClient,

    /** The wrapped client's tool support (TOOLS-006); the check sends no code or question. */
    async supportsTools(opts) {
      if (typeof client.supportsTools !== 'function') return { supported: false, reason: 'This provider does not support tool calls.' };
      return client.supportsTools(opts);
    },

    /**
     * The guard node for one piece of outbound text that is not a whole
     * request: an Investigate tool result (TOOLS-007, request kind 'tool').
     * Runs the same checks as generate() — deny list, secrets, PII and the
     * local-LLM tier when it is on — and writes one guard_log row. Never asks
     * the user: a block, or a check that fails (fails closed), withholds the
     * text; a warn finding redacts every flagged span; a redact finding
     * redacts as generate() does. Never throws for a guard decision.
     * With log 'blocked' (Investigate's question check, which sends nothing
     * itself: the generate() that follows logs the request) a row is written
     * only when the text is withheld, and guardLogId is null otherwise.
     *
     * @param {{text: string, requestKind?: string, signal?: AbortSignal, log?: 'always'|'blocked'}} opts
     * @returns {Promise<{decision: 'sent'|'redacted'|'withheld', text: string|null, guardLogId: number|null, action: string, reason: string}>}
     */
    async guardText({ text, requestKind: kind = 'tool', signal, log: logMode = 'always' } = {}) {
      if (!REQUEST_KINDS.includes(kind)) throw new TypeError(`requestKind must be one of ${REQUEST_KINDS.join(', ')}`);
      const { provider: providerId, model } = client.describe();
      const original = [{ role: 'user', content: typeof text === 'string' ? text : String(text ?? '') }];
      const log = (action, payloadMessages, findings, keepText = false) => {
        if (logMode === 'blocked' && (action === A.SENT || action === A.REDACTED)) return null;
        const payload = serializePayload(payloadMessages);
        return insertGuardLog(db, {
          createdAt: now(),
          provider: providerId,
          model,
          requestKind: kind,
          payloadSha256: sha256(payload),
          payloadBytes: Buffer.byteLength(payload, 'utf8'),
          findings: findings.map(logFinding),
          action,
          sentText: keepText ? payload : null,
        });
      };
      const withheld = (action, findings, reason) => ({
        decision: TEXT_GUARD_DECISIONS.WITHHELD,
        text: null,
        guardLogId: log(action, original, findings),
        action,
        reason,
      });

      let checked;
      let keepFullSentText = false;
      let llmTier;
      try {
        const settings = guardSettings.getGuardSettings();
        keepFullSentText = settings?.keepFullSentText === true;
        llmTier = activeLlmTier(guardSettings);
        checked = checkMessages(original, settings, guard);
      } catch {
        return withheld(A.FAILED_CLOSED, [], 'The outbound guard could not check this result, so it was not sent.');
      }
      if (llmTier) {
        try {
          if (typeof llm.resolveProvider !== 'function') throw new LlmGuardFailure(LLM_GUARD_FAILURES.NO_PROVIDER);
          const local = llm.resolveProvider({ provider: llmTier.llmTierProvider, model: llmTier.llmTierModel });
          const outcome = await runLlmGuard({ provider: local, messages: original, action: llmTier.llmTierAction, timeoutMs: llm.timeoutMs, signal, clock: llm.clock });
          checked = mergeLlmFindings(checked, original, outcome.findings);
        } catch (err) {
          const failure = err instanceof LlmGuardFailure ? err : new LlmGuardFailure(LLM_GUARD_FAILURES.NO_PROVIDER);
          return withheld(A.FAILED_CLOSED, checked.findings, failure.reason);
        }
      }
      const { decision, reason, findings, redacted, allRedacted } = checked;
      if (decision === 'block') return withheld(A.BLOCKED, findings, reason || 'Blocked, not sent.');
      if (decision === 'send') {
        return { decision: TEXT_GUARD_DECISIONS.SENT, text: original[0].content, guardLogId: log(A.SENT, original, findings, keepFullSentText), action: A.SENT, reason };
      }
      const toSend = decision === 'warn' ? allRedacted : redacted;
      return {
        decision: TEXT_GUARD_DECISIONS.REDACTED,
        text: toSend[0].content,
        guardLogId: log(A.REDACTED, toSend, findings, keepFullSentText),
        action: A.REDACTED,
        reason: 'Sent with redaction.',
      };
    },

    generate({ messages, stream = true, signal, ...rest } = {}) {
      return createGenerationStream(async (push) => {
        const description = client.describe();
        const { provider: providerId, model } = description;
        const base = { provider: providerId, model };
        const original = normalizeMessages(messages);
        // A CLI client reports its bypass state; it is told the state logged here.
        const cliBypass = typeof description.bypass === 'boolean' ? description.bypass : null;

        const log = (action, payloadMessages, findings, keepText = false) => {
          const payload = serializePayload(payloadMessages);
          return insertGuardLog(db, {
            createdAt: now(),
            provider: providerId,
            model,
            requestKind,
            payloadSha256: sha256(payload),
            payloadBytes: Buffer.byteLength(payload, 'utf8'),
            findings: findings.map(logFinding),
            action,
            sentText: keepText ? payload : null,
          });
        };
        const cancelledResult = (guardLogId) => ({ ...base, text: '', cancelled: true, tokenCount: 0, guardLogId, guardAction: A.CANCELLED });

        // Bypass (LCLI-003): no guard; one 'bypassed' row; the payload is sent unchanged.
        if (cliBypass === true) {
          let keepText = false;
          try {
            keepText = guardSettings.getGuardSettings()?.keepFullSentText === true;
          } catch {
            keepText = false;
          }
          if (signal?.aborted) return cancelledResult(log(A.CANCELLED, original, []));
          const guardLogId = log(A.BYPASSED, original, [], keepText);
          let result;
          try {
            const inner = client.generate({ ...rest, messages: original, stream, signal, expectBypass: true });
            for await (const token of inner) push(token);
            result = (await inner.result) ?? {};
          } catch (err) {
            if (err && typeof err === 'object') err.guardLogId = guardLogId;
            throw err;
          }
          return { ...base, ...result, guardLogId, guardAction: A.BYPASSED };
        }

        // 1. Check the whole payload. Any failure here fails closed.
        let checked;
        let keepFullSentText;
        let askBefore;
        let llmTier;
        try {
          const settings = guardSettings.getGuardSettings();
          keepFullSentText = settings?.keepFullSentText === true;
          askBefore = askBeforeEachRequest() === true;
          llmTier = activeLlmTier(guardSettings);
          checked = checkMessages(original, settings, guard);
        } catch {
          const guardLogId = log(A.FAILED_CLOSED, original, []);
          throw new ProviderError('The outbound guard could not check this request, so nothing was sent.', {
            code: GUARD_ERROR_CODES.FAILED_CLOSED,
            provider: providerId,
            guardLogId,
          });
        }

        // 1b. The local-LLM tier (LCLI-004). Any failure fails closed.
        let guardLatencyMs;
        if (llmTier) {
          let outcome;
          try {
            if (typeof llm.resolveProvider !== 'function') throw new LlmGuardFailure(LLM_GUARD_FAILURES.NO_PROVIDER);
            const local = llm.resolveProvider({ provider: llmTier.llmTierProvider, model: llmTier.llmTierModel });
            outcome = await runLlmGuard({
              provider: local,
              messages: original,
              action: llmTier.llmTierAction,
              timeoutMs: llm.timeoutMs,
              signal,
              clock: llm.clock,
            });
          } catch (err) {
            if (signal?.aborted) return cancelledResult(log(A.CANCELLED, original, checked.findings));
            const failure = err instanceof LlmGuardFailure ? err : new LlmGuardFailure(LLM_GUARD_FAILURES.NO_PROVIDER);
            const guardLogId = log(A.FAILED_CLOSED, original, checked.findings);
            throw new ProviderError(failure.reason, {
              code: GUARD_ERROR_CODES.FAILED_CLOSED,
              provider: providerId,
              guardLogId,
              reason: failure.reason,
              guardFailure: failure.failure,
              ...(Number.isFinite(failure.latencyMs) ? { guardLatencyMs: failure.latencyMs } : {}),
            });
          }
          guardLatencyMs = outcome.latencyMs;
          try {
            guardSettings.setLlmTierLastLatencyMs?.(guardLatencyMs);
          } catch {
            // the measurement is informational; the request goes on
          }
          checked = mergeLlmFindings(checked, original, outcome.findings);
        }
        const latency = guardLatencyMs === undefined ? {} : { guardLatencyMs };
        const { decision, reason, findings, redacted, allRedacted } = checked;

        // 2. Decide.
        if (decision === 'block') {
          const guardLogId = log(A.BLOCKED, original, findings);
          throw new ProviderError(reason || 'Blocked, not sent.', { code: GUARD_ERROR_CODES.BLOCKED, provider: providerId, guardLogId, reason, ...latency });
        }

        let toSend;
        let action;
        if (decision === 'warn' || askBefore) {
          let choice = 'cancel';
          if (typeof confirm === 'function' && !signal?.aborted) {
            try {
              choice = await confirm({
                provider: providerId,
                model,
                requestKind,
                decision,
                reason,
                findings: findings.map((f) => ({ ...f })),
                messages: redacted, // what "Send anyway" sends: warned spans kept, redact-action spans still redacted
                redactedMessages: allRedacted, // what "Send redacted" sends: every flagged span redacted
                originalMessages: original, // main only: the spans index into these, for in-context excerpts (GUARD-005)
                askBeforeEachRequest: askBefore,
                signal,
              });
            } catch {
              choice = 'cancel';
            }
          }
          if (choice === 'send_redacted') {
            toSend = allRedacted;
            action = findings.length > 0 ? A.REDACTED : A.SENT;
          } else if (choice === 'send_anyway') {
            toSend = redacted;
            action = decision === 'warn' ? A.WARNED_SENT : decision === 'redact' ? A.REDACTED : A.SENT;
          } else {
            return cancelledResult(log(A.CANCELLED, original, findings));
          }
        } else if (decision === 'redact') {
          toSend = redacted;
          action = A.REDACTED;
        } else {
          toSend = original;
          action = A.SENT;
        }
        if (signal?.aborted) return cancelledResult(log(A.CANCELLED, toSend, findings));

        // 3. Log what is about to be sent, then 4. send it.
        const guardLogId = log(action, toSend, findings, keepFullSentText);
        let result;
        try {
          const inner = client.generate({ ...rest, messages: toSend, stream, signal, ...(cliBypass === false ? { expectBypass: false } : {}) });
          for await (const token of inner) push(token);
          result = (await inner.result) ?? {};
        } catch (err) {
          try {
            setGuardLogAction(db, guardLogId, A.FAILED);
          } catch {
            // the row stays as written
          }
          if (err && typeof err === 'object') err.guardLogId = guardLogId;
          throw err;
        }
        return { ...base, ...result, ...latency, guardLogId, guardAction: action };
      });
    },
  };
  guardedProviders.add(provider);
  return provider;
}

/**
 * @param {object} deps
 * @param {object} deps.providerSettings  from createProviderSettingsStore
 * @param {{getKey: Function}} deps.keyStore  the GUARD-002 key store (read by the clients only)
 * @param {{getGuardSettings: Function}} deps.guardSettings  from createGuardSettingsStore
 * @param {typeof fetch} [deps.fetch]
 * @param {() => number} [deps.now]  clock, unix seconds
 * @param {typeof defaultRunGuard} [deps.runGuard]  the guard (tests inject failures)
 * @param {(override: {provider: 'embedded'|'ollama'|null, model: string|null}) => object} [deps.resolveLocalGuardProvider]
 *        the local provider for the LLM guard tier (./llmGuard.js createLocalGuardProviderResolver);
 *        without it an enabled tier fails closed
 * @param {number} [deps.llmGuardTimeoutMs]  how long one LLM guard check may take
 * @param {() => number} [deps.clock]  monotonic milliseconds, for the check latency
 * @param {object} [deps.cli]  extra createCliProvider options (spawn, findCli, platform, ...; tests stub spawn)
 * @param {() => string|null} [deps.getRepoPath]  the open repo's root: a CLI's working directory in bypass mode (LCLI-003)
 */
export function createGuardedSend({
  providerSettings,
  keyStore,
  guardSettings,
  fetch,
  now = () => Math.floor(Date.now() / 1000),
  runGuard = defaultRunGuard,
  resolveLocalGuardProvider = null,
  llmGuardTimeoutMs = DEFAULT_LLM_GUARD_TIMEOUT_MS,
  clock = () => performance.now(),
  cli = {},
  getRepoPath = () => null,
} = {}) {
  if (!providerSettings || typeof providerSettings.getActiveProvider !== 'function') {
    throw new TypeError('createGuardedSend needs the provider settings store');
  }
  if (!keyStore || typeof keyStore.getKey !== 'function') throw new TypeError('createGuardedSend needs the API key store');
  if (!guardSettings || typeof guardSettings.getGuardSettings !== 'function') throw new TypeError('createGuardedSend needs the guard settings store');
  if (typeof runGuard !== 'function') throw new TypeError('runGuard must be a function');
  const llm = { resolveProvider: resolveLocalGuardProvider, timeoutMs: llmGuardTimeoutMs, clock };

  /** 'client' for OpenRouter / Direct API, 'cli' for a local CLI, 'ollama' for a non-loopback Ollama endpoint, else null (local). */
  function remoteKind() {
    const active = providerSettings.getActiveProvider();
    if (active === 'openrouter' || active === DIRECT_ACTIVE_PROVIDER) return 'client';
    if (isCliProviderId(active)) return 'cli';
    if (active === 'ollama' && isRemoteOllamaEndpoint(providerSettings.getOllamaConfig?.()?.endpoint)) return 'ollama';
    return null;
  }

  function currentRepoPath() {
    try {
      const p = getRepoPath?.();
      return typeof p === 'string' && p !== '' ? p : null;
    } catch {
      return null;
    }
  }

  function buildClient(kind, { repoPath } = {}) {
    if (kind === 'cli') {
      const id = providerSettings.getActiveProvider();
      const root = typeof repoPath === 'string' && repoPath !== '' ? repoPath : currentRepoPath();
      return createCliProvider({
        ...cli,
        id,
        keyStore,
        getConfig: () => providerSettings.getCliConfig(id),
        ...(root ? { repoPath: root } : {}),
      });
    }
    if (kind === 'ollama') {
      return createOllamaProvider({ getConfig: () => providerSettings.getOllamaConfig(), allowRemote: true, fetch });
    }
    return createRemoteClient({ settings: providerSettings, keyStore, fetch });
  }

  const askBeforeEachRequest = () =>
    providerSettings.getActiveProvider() === DIRECT_ACTIVE_PROVIDER && providerSettings.getAskBeforeEachRequest?.() === true;

  /** "Local LLM only" (epic 43); an unreadable setting counts as on, so a failure never sends. */
  function localOnly() {
    if (typeof providerSettings.getLocalLlmOnly !== 'function') return false;
    try {
      return providerSettings.getLocalLlmOnly() === true;
    } catch {
      return true;
    }
  }

  function localOnlyRefusal(what, provider) {
    return new ProviderError(`"Local LLM only" is on, so ${what} was not sent. Turn it off in Settings → LLM Provider to use an external LLM service.`, {
      code: LOCAL_ONLY_ERROR_CODE,
      ...(provider ? { provider } : {}),
    });
  }

  /** The remote kind of the active provider; throws local_only instead when "Local LLM only" is on. */
  function allowedRemoteKind(what) {
    const kind = remoteKind();
    if (kind && localOnly()) throw localOnlyRefusal(what, providerSettings.getActiveProvider());
    return kind;
  }

  return {
    /** True when the active provider sends requests off this machine (callers then get local_only while "Local LLM only" is on). */
    isRemoteActive: () => remoteKind() !== null,

    /** describe() of the active remote provider (with guarded: true), or null when it is local. Throws local_only while "Local LLM only" is on. */
    describe() {
      const kind = allowedRemoteKind('the request');
      return kind ? { ...buildClient(kind).describe(), guarded: true } : null;
    },

    /**
     * Whether the active remote provider and model take tool calls (TOOLS-008,
     * FR-203), for Ask's Investigate switch: { supported, reason }. Needs no
     * database and sends no code or question. Rejects only with local_only,
     * while "Local LLM only" is on and a remote provider is stored as active.
     *
     * @param {{signal?: AbortSignal}} [opts]
     */
    async supportsTools(opts) {
      const kind = allowedRemoteKind('the tool support check');
      if (!kind) return { supported: false, reason: 'No remote provider is active.' };
      try {
        const client = buildClient(kind);
        if (typeof client.supportsTools !== 'function') return { supported: false, reason: 'This provider does not support tool calls.' };
        const r = await client.supportsTools(opts);
        return { supported: r?.supported === true, reason: r?.supported === true ? null : String(r?.reason || 'This provider does not support tool calls.') };
      } catch (err) {
        return { supported: false, reason: err?.message ?? String(err) };
      }
    },

    /**
     * OpenRouter's model list for the model picker (GUARD-005, FR-068), fetched
     * with the stored key. Sends no code or question, so there is nothing to
     * guard; the key stays in the request header. Throws a ProviderError
     * (local_only while "Local LLM only" is on, without a fetch).
     *
     * @param {{signal?: AbortSignal}} [opts]
     */
    async listOpenRouterModels({ signal } = {}) {
      if (localOnly()) throw localOnlyRefusal('the OpenRouter model list request', 'openrouter');
      return listOpenRouterModelsInternal({ keyStore, fetch, signal });
    },

    /**
     * Settings → Local CLI "Test" (epic 13 LCLI-005): runs CLI `id` once with
     * the fixed CLI_TEST_PROMPT and guardrails on, whatever the bypass
     * setting: the guarded (no-tools) template, no repository path, a temp
     * working directory outside the repo. The prompt is a constant that holds
     * no code, question or repository data, so there is nothing to guard and
     * no guard_log row (like listOpenRouterModels). The run timeout is capped
     * at CLI_TEST_TIMEOUT_MS. Resolves { provider, model, text, durationMs };
     * throws the runner's ProviderError (local_only while "Local LLM only" is
     * on, without running the CLI).
     *
     * @param {{id: string, signal?: AbortSignal}} opts
     */
    async testCli({ id, signal } = {}) {
      if (!isCliProviderId(id)) throw new TypeError(`Unknown CLI provider: ${id}`);
      if (localOnly()) throw localOnlyRefusal('the CLI test', id);
      const client = createCliProvider({
        ...cli,
        id,
        keyStore,
        getConfig: () => {
          const config = providerSettings.getCliConfig(id);
          const timeoutMs = Math.min(Number.isFinite(config?.timeoutMs) ? config.timeoutMs : CLI_TEST_TIMEOUT_MS, CLI_TEST_TIMEOUT_MS);
          return { args: config?.args, timeoutMs, bypass: false };
        },
      });
      const started = clock();
      const stream = client.generate({ messages: composePrompt('cli.connectionTest'), stream: false, signal, expectBypass: false });
      for await (const _token of stream) {
        // the whole answer arrives at the end
      }
      const result = (await stream.result) ?? {};
      return { provider: id, model: result.model ?? client.describe().model, text: String(result.text ?? ''), durationMs: Math.max(0, Math.round(clock() - started)) };
    },

    /**
     * The guarded provider for the active remote provider, or null when it is local.
     * Throws a local_only ProviderError (no client, no guard_log row) while "Local LLM only" is on.
     *
     * @param {object} opts
     * @param {import('better-sqlite3').Database} opts.db  the repo's writable insight.db (guard_log is written there)
     * @param {'ask'|'explain'|'summary'|'diagram'|'help'|'tool'} [opts.requestKind]
     * @param {(request: object) => Promise<'send_redacted'|'send_anyway'|'cancel'>} [opts.confirm]
     * @param {string} [opts.repoPath]  the repo root (default: getRepoPath()); a CLI's cwd in bypass mode
     */
    providerFor({ db, requestKind = 'ask', confirm, repoPath } = {}) {
      const kind = allowedRemoteKind('the request');
      if (!kind) return null;
      if (!db || typeof db.prepare !== 'function') throw new TypeError('The guarded send path needs an open insight.db');
      if (!REQUEST_KINDS.includes(requestKind)) throw new TypeError(`requestKind must be one of ${REQUEST_KINDS.join(', ')}`);
      const client = buildClient(kind, { repoPath });
      return guardedProvider({ client, db, guardSettings, requestKind, confirm, askBeforeEachRequest, now, guard: runGuard, llm });
    },
  };
}
