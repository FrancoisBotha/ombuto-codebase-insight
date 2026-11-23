// Handlers behind the phone-home audit channels (EGRS-008, epic 35 §3
// "Phone-home audit", FR-198, NFR-066): EGRESS_AUDIT_PREFLIGHT, _START,
// _CANCEL, _STATUS, _LATEST and the EGRESS_AUDIT_EVENT progress events.
// Modelled on ../codemap/codemapIpc.js and pure of Electron: main injects the
// repo, database access, CLI detection, the LLM provider and the event sink.
//
// - preflight: what the confirmation dialog shows. The providers: the LLM
//   provider ('llm', local or remote as its privacy badge says) and the
//   installed CLI agents that can read the repo with read-only tools (Claude
//   Code, Gemini CLI; always remote: the CLI sends the prompt to its own
//   provider). The default is a local provider; with none, the user must pick
//   one. The rough size: the prompt's bytes and estimated tokens, the
//   destinations and call sites.
// - start ({ provider }): one run per repo at a time. The prompt is
//   egress.audit (prompt registry) with the computed context
//   (./egressAuditContext.js).
//   - 'llm': the computed context plus code excerpts, through
//     resolveProvider (request kind egress_audit): a remote provider is the
//     guarded wrapper, so the outbound guard checks the payload and writes the
//     guard_log row; a local provider sends nothing off the machine.
//   - a CLI agent: the code map's read-only template (../codemap/codemapTemplate.js),
//     the CLI's cwd is the repo root and it reads the files itself. As for a
//     code map run, one guard_log row (request kind egress_audit, action
//     bypassed, the prompt's SHA-256 and size) is written before anything
//     runs; if it can't be written, nothing runs.
// - the reply is verified and stored in ai_egress_audit (./egressAuditStore.js).
// - latest: the newest audit of the analysed commit.
// Every handler answers { ok: false, code, message } instead of throwing.
import crypto from 'node:crypto';
import path from 'node:path';
import { composePrompt } from '../prompts/promptRegistry.js';
import { insertGuardLog } from '../guard/guardLog.js';
import { serializePayload, GUARD_LOG_ACTIONS } from '../guard/guardedSend.js';
import { messagesToPrompt } from '../providers/cli/cliProvider.js';
import { CLI_DEFINITIONS } from '../providers/cli/cliDetect.js';
import { cliIdOf } from '../providers/cli/cliTemplates.js';
import { findCompletedRun } from '../../queries/repoQueries.js';
import { CODEMAP_PROVIDERS, isCodemapProvider, buildCodemapTemplate } from '../codemap/codemapTemplate.js';
import { startCodemapRun } from '../codemap/codemapRun.js';
import { buildEgressAuditContext } from './egressAuditContext.js';
import { storeEgressAudit, getLatestEgressAudit } from './egressAuditStore.js';

/** guard_log.request_kind of a phone-home audit. */
export const EGRESS_AUDIT_REQUEST_KIND = 'egress_audit';

/** The id of the LLM provider option. */
export const LLM_PROVIDER_ID = 'llm';

const ACTIVE = new Set(['starting', 'running', 'validating']);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const messageOf = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const displayName = (id) => CLI_DEFINITIONS.find((d) => d.id === cliIdOf(id))?.displayName ?? id;
const NO_ANALYSIS = 'This commit has not been analysed yet. Analyse it, then run the audit.';

/**
 * @param {object} deps
 * @param {() => {repoId: string, path: string, headSha: string, name?: string}|null} deps.currentRepo
 * @param {(fn: (db) => any) => any} deps.readDb  runs fn on the open repo's readonly insight.db
 * @param {(repo: object, fn: (db) => any) => Promise<any>} deps.withWriteDb  runs fn (may be async) on a writable connection
 * @param {() => Promise<Array<{id: string, installed: boolean, displayName?: string}>>} deps.detectClis
 * @param {object} deps.providerSettings  getCodemapTimeoutMs, getCliBypassTemplate
 * @param {{getGuardSettings: () => {keepFullSentText?: boolean}}} deps.guardSettings
 * @param {() => {ok: boolean, remote?: boolean, provider?: string, model?: string, badge?: string, message?: string}} deps.llmStatus
 * @param {(opts: {db: object, requestKind: string, confirm?: Function}) => {ok: boolean, provider?: object, message?: string}} deps.resolveProvider
 * @param {(request: object, context: object) => Promise<string>} [deps.confirmSend]  a guard confirmation in the window that asked
 * @param {(repoId: string) => object[]} [deps.getAllowlist]  the repo's expected services
 * @param {(event: {type: string, run: object}) => void} [deps.emit]
 * @param {Function} [deps.startAgentRun]  defaults to the code map runner
 * @param {object} [deps.run]  extra runner options (tests)
 * @param {{getKey: Function}} [deps.keyStore]
 * @param {() => number} [deps.now]
 */
export function createEgressAuditHandlers({
  currentRepo,
  readDb,
  withWriteDb,
  detectClis = async () => [],
  providerSettings,
  guardSettings,
  llmStatus = () => ({ ok: false, message: 'No AI provider is set up.' }),
  resolveProvider,
  confirmSend = null,
  getAllowlist = () => [],
  emit = () => {},
  startAgentRun = startCodemapRun,
  run: runOptions = {},
  keyStore = null,
  now = () => Date.now(),
} = {}) {
  if (typeof currentRepo !== 'function') throw new TypeError('createEgressAuditHandlers needs currentRepo()');
  if (typeof withWriteDb !== 'function') throw new TypeError('createEgressAuditHandlers needs withWriteDb()');

  const runs = new Map();
  const pending = new Set();
  let nextRunId = 1;

  function view(entry) {
    if (!entry) return null;
    const { handle: _h, abort: _a, ...rest } = entry;
    const elapsedMs = ACTIVE.has(entry.state) ? Math.max(0, now() - entry.startedAt) : entry.elapsedMs;
    return { ...rest, elapsedMs };
  }
  const send = (type, entry) => {
    try {
      emit({ type, run: view(entry) });
    } catch {
      // a closed window must not break the run
    }
  };
  const isActive = (repoId) => ACTIVE.has(runs.get(repoId)?.state);

  function allowlistOf(repo) {
    try {
      const list = getAllowlist(repo.repoId);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  async function providers() {
    const out = [];
    let llm = null;
    try {
      llm = llmStatus?.() ?? null;
    } catch {
      llm = null;
    }
    if (llm?.ok) {
      out.push({ id: LLM_PROVIDER_ID, kind: 'llm', label: llm.badge || llm.model || 'LLM provider', provider: llm.provider ?? null, model: llm.model ?? null, remote: llm.remote === true });
    }
    let detected = [];
    try {
      detected = (await detectClis?.()) ?? [];
    } catch {
      detected = [];
    }
    for (const id of CODEMAP_PROVIDERS) {
      const c = (Array.isArray(detected) ? detected : []).find((x) => x?.id === id && x.installed === true);
      if (c) out.push({ id, kind: 'agent', label: c.displayName ?? displayName(id), provider: id, model: null, remote: true });
    }
    return out;
  }

  const defaultOf = (list) => list.find((p) => !p.remote)?.id ?? null;

  /** The computed context, or null without an analysed commit. */
  function facts(repo, { excerpts }) {
    return readDb((db) => {
      if (!findCompletedRun(db, repo.headSha)) return null;
      return buildEgressAuditContext(db, repo.headSha, { allowlist: allowlistOf(repo), excerpts });
    });
  }

  function valuesFor(repo, ctx, mode) {
    return {
      repoName: repo.name ?? path.basename(repo.path),
      commit: repo.headSha,
      computedContext: ctx.text,
      excerpts: ctx.excerpts,
      mode,
    };
  }

  async function finish(entry, repo, outcome) {
    entry.elapsedMs = Math.max(0, now() - entry.startedAt);
    entry.finishedAt = now();
    if (outcome.status === 'cancelled' || outcome.status === 'timeout') {
      entry.state = outcome.status;
      entry.error = outcome.error ?? null;
      send(entry.state, entry);
      return;
    }
    entry.state = 'validating';
    send('progress', entry);
    let result;
    try {
      result = await withWriteDb(repo, (db) =>
        storeEgressAudit(
          db,
          {
            commitSha: repo.headSha,
            provider: entry.storedProvider,
            model: outcome.model ?? entry.model,
            rawOutput: outcome.text ?? outcome.rawOutput ?? '',
            guardLogId: outcome.guardLogId ?? entry.guardLogId ?? null,
            error: outcome.status === 'failed' ? outcome.error ?? 'The audit run failed.' : null,
          },
          { now },
        ),
      );
    } catch (err) {
      result = { ok: false, code: 'store_failed', message: messageOf(err) };
    }
    entry.result = result ?? null;
    entry.state = result?.ok ? 'done' : 'failed';
    if (!result?.ok) {
      entry.code = result?.code ?? 'failed';
      entry.error = result?.message ?? null;
    }
    send(entry.state, entry);
  }

  function track(entry, repo, promise) {
    const settled = promise
      .then((outcome) => finish(entry, repo, outcome))
      .catch((err) => {
        entry.state = 'failed';
        entry.error = messageOf(err);
        send('failed', entry);
      })
      .finally(() => pending.delete(settled));
    pending.add(settled);
  }

  async function startLlm(entry, repo, option, ctx, context) {
    const messages = composePrompt('egress.audit', valuesFor(repo, ctx, 'llm'));
    entry.model = option.model ?? option.label;
    entry.storedProvider = `llm:${option.provider ?? 'unknown'}`;
    const abort = new AbortController();
    entry.abort = abort;
    const work = withWriteDb(repo, async (db) => {
      const sender = context?.sender;
      const confirm = typeof confirmSend === 'function' ? (req) => confirmSend(req, { sender }) : undefined;
      const chosen = resolveProvider({ db, requestKind: EGRESS_AUDIT_REQUEST_KIND, ...(confirm ? { confirm } : {}) });
      if (!chosen?.ok) return { status: 'failed', error: chosen?.message ?? 'No AI provider is available.' };
      const describe = chosen.provider.describe?.() ?? {};
      try {
        const stream = chosen.provider.generate({ messages, stream: false, format: 'json', signal: abort.signal });
        const res = await stream.result;
        if (res?.cancelled) {
          return abort.signal.aborted
            ? { status: 'cancelled', error: 'The audit was cancelled.' }
            : { status: 'failed', error: 'The outbound guard did not send the request.', guardLogId: res.guardLogId ?? null };
        }
        return { status: 'ok', text: String(res?.text ?? ''), model: res?.model ?? describe.model ?? entry.model, guardLogId: Number.isInteger(res?.guardLogId) ? res.guardLogId : null };
      } catch (err) {
        if (abort.signal.aborted) return { status: 'cancelled', error: 'The audit was cancelled.' };
        return { status: 'failed', error: messageOf(err), guardLogId: Number.isInteger(err?.guardLogId) ? err.guardLogId : null };
      }
    });
    entry.state = 'running';
    send('started', entry);
    track(entry, repo, work);
  }

  async function startAgent(entry, repo, option, ctx, release) {
    let template;
    try {
      template = buildCodemapTemplate(option.id, providerSettings?.getCliBypassTemplate?.(option.id));
    } catch (err) {
      return release(fail(err.code ?? 'invalid_template', messageOf(err)));
    }
    const messages = composePrompt('egress.audit', valuesFor(repo, ctx, 'agent'));
    const payload = serializePayload(messages);
    let keepText = false;
    try {
      keepText = guardSettings?.getGuardSettings?.()?.keepFullSentText === true;
    } catch {
      keepText = false;
    }
    let guardLogId;
    try {
      guardLogId = await withWriteDb(repo, (db) =>
        insertGuardLog(db, {
          createdAt: Math.floor(now() / 1000),
          provider: option.id,
          model: option.label,
          requestKind: EGRESS_AUDIT_REQUEST_KIND,
          payloadSha256: sha256(payload),
          payloadBytes: Buffer.byteLength(payload, 'utf8'),
          findings: [],
          action: GUARD_LOG_ACTIONS.BYPASSED,
          sentText: keepText ? payload : null,
        }),
      );
    } catch (err) {
      return release(fail('log_failed', `The run could not be logged, so nothing was sent: ${messageOf(err)}`));
    }
    if (!Number.isInteger(guardLogId)) return release(fail('log_failed', 'The run could not be logged, so nothing was sent.'));
    Object.assign(entry, { state: 'running', model: option.label, storedProvider: option.id, guardLogId });
    entry.handle = startAgentRun({
      ...runOptions,
      template,
      prompt: messagesToPrompt(messages),
      repoRoot: repo.path,
      timeoutMs: providerSettings?.getCodemapTimeoutMs?.() ?? 30 * 60_000,
      keyStore,
      onProgress: (s) => {
        if (entry.state !== 'running') return;
        Object.assign(entry, { filesRead: s.filesRead, toolCalls: s.toolCalls });
        if (s.model) entry.model = s.model;
        send('progress', entry);
      },
    });
    send('started', entry);
    track(
      entry,
      repo,
      entry.handle.done.then((o) => ({ ...o, model: o?.progress?.model ?? undefined })),
    );
    return null;
  }

  return {
    /**
     * EGRESS_AUDIT_PREFLIGHT → { ok: true, repoName, providers: [{ id, kind, label, remote }], defaultProvider,
     * size: { bytes, tokens, destinations, sites, telemetry }, running } | a failure.
     */
    async preflight() {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'No repository is open.');
      let ctx;
      try {
        ctx = facts(repo, { excerpts: true });
      } catch (err) {
        return fail('no_analysis', `The analysis could not be read: ${messageOf(err)}`);
      }
      if (!ctx) return fail('no_analysis', NO_ANALYSIS);
      const list = await providers();
      const payload = serializePayload(composePrompt('egress.audit', valuesFor(repo, ctx, 'llm')));
      const bytes = Buffer.byteLength(payload, 'utf8');
      return {
        ok: true,
        repoName: repo.name ?? path.basename(repo.path),
        providers: list,
        defaultProvider: defaultOf(list),
        size: { bytes, tokens: Math.ceil(bytes / 4), destinations: ctx.destinations, sites: ctx.sites, telemetry: ctx.telemetry },
        running: isActive(repo.repoId),
      };
    },

    /**
     * EGRESS_AUDIT_START ({ provider }) → { ok: true, runId, provider, startedAt, guardLogId? } | a failure
     * (no_repo, bad_request, busy, no_provider, unsupported_provider, cli_not_installed, no_analysis, log_failed).
     * `context.sender` is the window that asked (guard confirmations go there).
     */
    async start(request, context = {}) {
      if (request !== undefined && request !== null && !isPlainObject(request)) return fail('bad_request', 'The start request must be an object.');
      const req = request ?? {};
      if (req.provider !== undefined && req.provider !== null && typeof req.provider !== 'string') return fail('bad_request', '"provider" must be a string.');
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'No repository is open.');
      if (isActive(repo.repoId)) return fail('busy', 'A phone-home audit is already running for this repository.');
      if (req.provider && req.provider !== LLM_PROVIDER_ID && !isCodemapProvider(req.provider)) {
        return fail('unsupported_provider', 'The audit runs with the LLM provider, Claude Code or Gemini CLI.');
      }
      const entry = { runId: nextRunId++, repoId: repo.repoId, state: 'starting', startedAt: now(), commitSha: repo.headSha };
      runs.set(repo.repoId, entry);
      const release = (failure) => {
        if (runs.get(repo.repoId) === entry) runs.delete(repo.repoId);
        return failure;
      };

      const list = await providers();
      const id = req.provider || defaultOf(list);
      if (!id) return release(fail('no_provider', 'No local provider is set up. Pick a provider: a remote one sends code excerpts off this machine.'));
      const option = list.find((p) => p.id === id);
      if (!option) {
        return release(id === LLM_PROVIDER_ID ? fail('no_provider', 'The LLM provider is not ready.') : fail('cli_not_installed', `${displayName(id)} is not installed.`));
      }
      let ctx;
      try {
        ctx = facts(repo, { excerpts: option.kind === 'llm' });
      } catch (err) {
        return release(fail('no_analysis', `The analysis could not be read: ${messageOf(err)}`));
      }
      if (!ctx) return release(fail('no_analysis', NO_ANALYSIS));
      Object.assign(entry, { provider: option.id, label: option.label, remote: option.remote });

      if (option.kind === 'llm') {
        await startLlm(entry, repo, option, ctx, context);
        return { ok: true, runId: entry.runId, provider: option.id, startedAt: entry.startedAt };
      }
      const failed = await startAgent(entry, repo, option, ctx, release);
      if (failed) return failed;
      return { ok: true, runId: entry.runId, provider: option.id, startedAt: entry.startedAt, guardLogId: entry.guardLogId };
    },

    /** EGRESS_AUDIT_CANCEL → { ok: true } | { ok: false, code: 'not_running' }. */
    cancel() {
      const repo = currentRepo();
      const entry = repo ? runs.get(repo.repoId) : null;
      if (!entry || entry.state !== 'running') return fail('not_running', 'No phone-home audit is running for this repository.');
      if (entry.handle) entry.handle.cancel();
      else entry.abort?.abort();
      return { ok: true };
    },

    /** EGRESS_AUDIT_STATUS → { ok: true, running, run }. */
    status() {
      const repo = currentRepo();
      const entry = repo ? runs.get(repo.repoId) : null;
      if (!entry || entry.state === 'starting') return { ok: true, running: Boolean(entry), run: null };
      return { ok: true, running: ACTIVE.has(entry.state), run: view(entry) };
    },

    /** EGRESS_AUDIT_LATEST → { ok: true, audit } (null when none) | { ok: false, code, message }. */
    latest() {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'No repository is open.');
      try {
        return { ok: true, audit: readDb((db) => getLatestEgressAudit(db, repo.headSha)) ?? null };
      } catch (err) {
        return fail('read_failed', `The audit could not be read: ${messageOf(err)}`);
      }
    },

    /** Resolves once no run is going (tests, shutdown). */
    async whenIdle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },

    /** Cancels every run (app quit). */
    dispose() {
      for (const entry of runs.values()) {
        if (entry.state !== 'running') continue;
        if (entry.handle) entry.handle.cancel();
        else entry.abort?.abort();
      }
    },
  };
}
