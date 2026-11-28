// Handlers behind the code map run channels (epic 26 CMAP-002, FR-161,
// FR-163, FR-166, FR-173): CODEMAP_PREFLIGHT, CODEMAP_START, CODEMAP_CANCEL,
// CODEMAP_STATUS and the CODEMAP_EVENT progress events. Pure of Electron:
// main injects the repo, the database access, CLI detection, the settings
// stores, git and the event sink, so unit tests drive the handlers with stubs.
//
// - preflight: the supported installed CLIs (Claude Code, Gemini CLI) and the
//   default one, the repo size from the analysis, HEAD vs the analysed commit
//   and the dirty state, the mode (full, or update with the stale modules of
//   the latest map's lock) and the run timeout.
// - start: one run per repo at a time. The run uses the code map template
//   (./codemapTemplate.js) for this run only: the cliBypassGuard setting and
//   the stored templates are never changed. The CLI's cwd is the repo root.
//   The prompt is codemap.instructions with the computed context
//   (./computedContext.js) and, in update mode, the previous map, the stale
//   modules and the affected flows (./updateContext.js). Before anything runs
//   one guard_log row is written: request_kind codemap, action bypassed, the
//   SHA-256 and byte length of the prompt messages as serialised for "What was
//   sent", and the full text only when "Keep full sent text" is on. If the row
//   can't be written, nothing runs.
// - progress: elapsed time, and for Claude Code the files read and the last
//   tool actions, pushed as { type: 'progress', run } and kept here, so
//   CODEMAP_STATUS answers the same after a renderer reload.
// - the raw output of a finished run goes to validateOutput with the run's
//   context; by default it is validated and stored in ai_code_map
//   (./codemapStore.js, CMAP-003) on a writable connection.
// - latest (CMAP-003): the latest ok map plus the latest failed run when it is
//   newer. stale: the changed, added and removed modules of the latest map's
//   lock against the analysed commit's fingerprints.
// - Local LLM only (epic 43 LOCLLM-001): while it is on, start refuses with
//   code local_only before anything runs or is logged.
// Every handler answers { ok: false, code, message } instead of throwing.
import crypto from 'node:crypto';
import path from 'node:path';
import { composePrompt } from '../prompts/promptRegistry.js';
import { insertGuardLog } from '../guard/guardLog.js';
import { serializePayload, GUARD_LOG_ACTIONS } from '../guard/guardedSend.js';
import { messagesToPrompt } from '../providers/cli/cliProvider.js';
import { CLI_DEFINITIONS } from '../providers/cli/cliDetect.js';
import { cliIdOf } from '../providers/cli/cliTemplates.js';
import { runGit as defaultRunGit } from '../../../shared/git/gitRunner.js';
import { normalisePatterns } from '../../../shared/files/pathExclusions.js';
import { findCompletedRun } from '../../queries/repoQueries.js';
import { getInventoryTotals } from '../../queries/inventoryQueries.js';
import { CODEMAP_PROVIDERS, isCodemapProvider, buildCodemapTemplate } from './codemapTemplate.js';
import { buildComputedContext } from './computedContext.js';
import { latestCodeMap, changedFiles, selectAffectedFlows } from './updateContext.js';
import { computeFingerprints, staleModules } from './fingerprints.js';
import { startCodemapRun } from './codemapRun.js';
import { storeCodemapRun, getLatestCodeMaps } from './codemapStore.js';

/** guard_log.request_kind of a code map run. */
export const CODEMAP_REQUEST_KIND = 'codemap';

const ACTIVE = new Set(['starting', 'running', 'validating']);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const messageOf = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const displayName = (id) => CLI_DEFINITIONS.find((d) => d.id === cliIdOf(id))?.displayName ?? id;

/**
 * HEAD and the dirty state of a work tree, through the read-only git runner:
 * dirty when a tracked file differs from HEAD or an untracked, not ignored
 * file exists.
 *
 * @param {string} repoPath
 * @param {{runGit?: typeof defaultRunGit}} [deps]
 * @returns {Promise<{headSha: string|null, dirty: boolean}>}
 */
export async function readWorktreeState(repoPath, { runGit = defaultRunGit } = {}) {
  const opts = { cwd: repoPath, timeoutMs: 15_000 };
  const head = String((await runGit(['rev-parse', 'HEAD'], opts)).stdout).trim();
  const tracked = String((await runGit(['diff', '--name-only', 'HEAD'], opts)).stdout).trim();
  const untracked = tracked ? '' : String((await runGit(['ls-files', '--others', '--exclude-standard'], opts)).stdout).trim();
  return { headSha: /^[0-9a-f]{40,64}$/.test(head) ? head : null, dirty: tracked !== '' || untracked !== '' };
}

/**
 * @param {object} deps
 * @param {() => {repoId: string, path: string, headSha: string, name?: string}|null} deps.currentRepo
 * @param {(fn: (db) => any) => any} deps.readDb  runs fn on the open repo's readonly insight.db; null without one
 * @param {(repo: object, fn: (db) => any) => any} deps.writeDb  runs fn on a short-lived writable connection
 * @param {() => Promise<Array<{id: string, installed: boolean, displayName?: string}>>} deps.detectClis
 * @param {object} deps.providerSettings  from createProviderSettingsStore
 * @param {{getGuardSettings: () => {keepFullSentText?: boolean}}} deps.guardSettings
 * @param {(repoId: string) => string[]} [deps.getExclusions]  the repo's Epic 15 exclusions
 * @param {(repoPath: string) => Promise<{headSha: string|null, dirty: boolean}>} [deps.gitState]
 * @param {(event: {type: string, run: object}) => void} [deps.emit]  CODEMAP_EVENT to every window
 * @param {(output: object) => Promise<object>|object} [deps.validateOutput]  defaults to storeCodemapRun on writeDb
 * @param {object} [deps.run]  extra startCodemapRun options (spawn, findCli, platform, ...; tests stub spawn)
 * @param {{getKey: Function}} [deps.keyStore]  its values are kept out of the CLI's env
 * @param {() => number} [deps.now]  clock, unix milliseconds
 */
export function createCodemapHandlers({
  currentRepo,
  readDb,
  writeDb,
  detectClis,
  providerSettings,
  guardSettings,
  getExclusions = () => [],
  gitState = (repoPath) => readWorktreeState(repoPath),
  emit = () => {},
  validateOutput: validateOutputDep = null,
  run: runOptions = {},
  keyStore = null,
  now = () => Date.now(),
} = {}) {
  if (typeof currentRepo !== 'function') throw new TypeError('createCodemapHandlers needs currentRepo()');
  if (!providerSettings || typeof providerSettings.getCodemapTimeoutMs !== 'function') {
    throw new TypeError('createCodemapHandlers needs the provider settings store');
  }

  const validateOutput =
    validateOutputDep ??
    ((output) => writeDb({ repoId: output.repoId, path: output.repoPath, headSha: output.commitSha }, (db) => storeCodemapRun(db, output, { now })));

  /** repoId → the run's entry (state, progress, handle). */
  const runs = new Map();
  const pending = new Set();

  /** "Local LLM only"; false with a store that doesn't have it, true when it can't be read (fails closed). */
  function localOnly() {
    if (typeof providerSettings.getLocalLlmOnly !== 'function') return false;
    try {
      return providerSettings.getLocalLlmOnly() === true;
    } catch {
      return true;
    }
  }
  let nextRunId = 1;

  const send = (type, entry) => {
    try {
      emit({ type, run: view(entry) });
    } catch {
      // a closed window must not break the run
    }
  };

  function view(entry) {
    if (!entry) return null;
    const { handle: _handle, cancelRequested: _c, ...rest } = entry;
    const elapsedMs = ACTIVE.has(entry.state) ? Math.max(0, now() - entry.startedAt) : entry.elapsedMs;
    return { ...rest, elapsedMs, recentActions: [...(entry.recentActions ?? [])] };
  }

  function excludedFor(repo) {
    let user = [];
    try {
      user = getExclusions(repo.repoId) ?? [];
    } catch {
      user = [];
    }
    return [...new Set(['.ombutocode/', ...normalisePatterns(Array.isArray(user) ? user : [])])];
  }

  async function supportedClis() {
    let detected = [];
    try {
      detected = (await detectClis?.()) ?? [];
    } catch {
      detected = [];
    }
    const installed = (Array.isArray(detected) ? detected : []).filter((c) => isCodemapProvider(c?.id) && c.installed === true);
    return CODEMAP_PROVIDERS.filter((id) => installed.some((c) => c.id === id)).map((id) => {
      const c = installed.find((x) => x.id === id);
      return { id, displayName: c.displayName ?? displayName(id), version: c.version ?? null };
    });
  }

  function defaultProviderOf(clis) {
    let active = null;
    try {
      active = providerSettings.getActiveProvider?.() ?? null;
    } catch {
      active = null;
    }
    if (clis.some((c) => c.id === active)) return active;
    return clis[0]?.id ?? null;
  }

  async function commitState(repo) {
    let head = null;
    let dirty = null;
    try {
      const state = await gitState(repo.path);
      head = state?.headSha ?? null;
      dirty = typeof state?.dirty === 'boolean' ? state.dirty : null;
    } catch {
      // git unavailable: unknown
    }
    return { analysed: repo.headSha, head, differs: head !== null && head !== repo.headSha, dirty };
  }

  /** What the analysis says: null without an analysed commit. */
  function analysisFacts(db, repo, excluded) {
    if (!findCompletedRun(db, repo.headSha)) return null;
    const totals = getInventoryTotals(db, repo.headSha);
    const latest = latestCodeMap(db);
    const stale = latest?.lock?.fingerprints ? staleModules(latest.lock, computeFingerprints(db, repo.headSha, { excluded })) : null;
    return { size: { files: totals.files, loc: totals.sourceLines }, latest, stale };
  }

  function readFacts(repo, excluded, extra) {
    try {
      return readDb((db) => {
        const facts = analysisFacts(db, repo, excluded);
        return facts && extra ? { ...facts, ...extra(db, facts) } : facts;
      });
    } catch (err) {
      return { error: messageOf(err) };
    }
  }

  const isActive = (repoId) => ACTIVE.has(runs.get(repoId)?.state);

  async function finishRun(entry, outcome, context) {
    entry.elapsedMs = outcome.durationMs;
    entry.finishedAt = now();
    Object.assign(entry, outcome.progress ? { filesRead: outcome.progress.filesRead, toolCalls: outcome.progress.toolCalls, recentActions: outcome.progress.recentActions } : {});
    if (outcome.progress?.model) entry.model = outcome.progress.model;
    if (outcome.status !== 'ok') {
      entry.state = outcome.status;
      entry.code = outcome.code ?? null;
      entry.error = outcome.error ?? null;
      send(outcome.status, entry);
      return;
    }
    entry.state = 'validating';
    send('progress', entry);
    let result;
    try {
      result = await validateOutput({
        ...context,
        rawOutput: outcome.text,
        model: entry.model,
        startedAt: entry.startedAt,
        durationMs: outcome.durationMs,
      });
    } catch (err) {
      result = { ok: false, code: 'validation_failed', message: messageOf(err) };
    }
    entry.result = result ?? null;
    entry.state = result?.ok === false ? 'failed' : 'done';
    if (entry.state === 'failed') {
      entry.code = result.code ?? 'validation_failed';
      entry.error = result.message ?? null;
    }
    send(entry.state, entry);
  }

  return {
    /**
     * CODEMAP_PREFLIGHT → { ok: true, repoId, repoName, clis, defaultProvider, size: { files, loc },
     * commit: { analysed, head, differs, dirty }, mode, stale, previousMapId, timeoutMs, running } | a failure.
     */
    async preflight() {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'No repository is open.');
      const excluded = excludedFor(repo);
      const facts = readFacts(repo, excluded);
      if (!facts) return fail('no_analysis', 'This commit has not been analysed yet. Analyse it, then generate the code map.');
      if (facts.error) return fail('no_analysis', `The analysis could not be read: ${facts.error}`);
      const clis = await supportedClis();
      return {
        ok: true,
        repoId: repo.repoId,
        repoName: repo.name ?? path.basename(repo.path),
        clis,
        defaultProvider: defaultProviderOf(clis),
        size: facts.size,
        commit: await commitState(repo),
        mode: facts.latest ? 'update' : 'full',
        stale: facts.stale,
        previousMapId: facts.latest?.id ?? null,
        excluded,
        timeoutMs: providerSettings.getCodemapTimeoutMs(),
        running: isActive(repo.repoId),
      };
    },

    /**
     * CODEMAP_START ({ provider?, mode? }) → { ok: true, runId, provider, mode, startedAt, guardLogId } | a failure
     * (local_only, no_repo, bad_request, busy, unsupported_provider, cli_not_installed, invalid_template, no_analysis, log_failed).
     */
    async start(request) {
      if (request !== undefined && request !== null && !isPlainObject(request)) return fail('bad_request', 'The start request must be an object.');
      const req = request ?? {};
      if (req.provider !== undefined && typeof req.provider !== 'string') return fail('bad_request', '"provider" must be a string.');
      if (req.mode !== undefined && req.mode !== 'full' && req.mode !== 'update') return fail('bad_request', '"mode" must be "full" or "update".');
      // "Local LLM only" (epic 43 LOCLLM-001): the code map runs a CLI that sends the prompt to its own
      // provider, so nothing runs (and no guard_log row is written) while it is on.
      if (localOnly()) {
        return fail(
          'local_only',
          '"Local LLM only" is on: the code map runs Claude Code or Gemini CLI, which send the prompt to an external LLM service, so it was not started.',
        );
      }
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'No repository is open.');
      if (isActive(repo.repoId)) return fail('busy', 'A code map run is already going for this repository.');
      if (req.provider !== undefined && !isCodemapProvider(req.provider)) {
        return fail('unsupported_provider', 'A code map needs Claude Code or Gemini CLI: other providers cannot read the repository with read-only tools.');
      }
      // Reserve the slot before the first await: one run per repo.
      const entry = { runId: nextRunId++, repoId: repo.repoId, state: 'starting', startedAt: now() };
      runs.set(repo.repoId, entry);
      const release = (failure) => {
        if (runs.get(repo.repoId) === entry) runs.delete(repo.repoId);
        return failure;
      };

      const clis = await supportedClis();
      const provider = req.provider ?? defaultProviderOf(clis);
      if (!provider) return release(fail('cli_not_installed', 'Neither Claude Code nor Gemini CLI is installed.'));
      if (!clis.some((c) => c.id === provider)) return release(fail('cli_not_installed', `${displayName(provider)} is not installed.`));

      let template;
      try {
        template = buildCodemapTemplate(provider, providerSettings.getCliBypassTemplate?.(provider));
      } catch (err) {
        return release(fail(err.code ?? 'invalid_template', messageOf(err)));
      }

      const excluded = excludedFor(repo);
      const wantUpdate = req.mode !== 'full';
      const facts = readFacts(repo, excluded, (db, f) => {
        const update = wantUpdate && f.latest ? f.latest : null;
        const changed = update ? changedFiles(db, repo.headSha, { previousCommit: update.lock?.commit ?? update.commitSha, stale: f.stale, excluded }) : [];
        return {
          computed: buildComputedContext(db, repo.headSha),
          update,
          affectedFlows: update ? selectAffectedFlows(db, repo.headSha, update.map, changed) : [],
        };
      });
      if (!facts) return release(fail('no_analysis', 'This commit has not been analysed yet. Analyse it, then generate the code map.'));
      if (facts.error) return release(fail('no_analysis', `The analysis could not be read: ${facts.error}`));

      const commit = await commitState(repo);
      const worktreeDirty = commit.differs || commit.dirty === true;
      const mode = facts.update ? 'update' : 'full';
      const values = {
        repoName: repo.name ?? path.basename(repo.path),
        commit: repo.headSha,
        worktreeDirty,
        excluded,
        computedContext: facts.computed.text,
        mode,
        previousMap: facts.update?.map ?? null,
        stale: facts.stale ?? { changed: [], added: [], removed: [] },
        affectedFlows: facts.affectedFlows,
      };
      const messages = composePrompt('codemap.instructions', values);
      const payload = serializePayload(messages);
      let keepText = false;
      try {
        keepText = guardSettings?.getGuardSettings?.()?.keepFullSentText === true;
      } catch {
        keepText = false;
      }
      let guardLogId;
      try {
        guardLogId = writeDb(repo, (db) =>
          insertGuardLog(db, {
            createdAt: Math.floor(now() / 1000),
            provider,
            model: displayName(provider),
            requestKind: CODEMAP_REQUEST_KIND,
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

      const timeoutMs = providerSettings.getCodemapTimeoutMs();
      Object.assign(entry, {
        state: 'running',
        provider,
        model: displayName(provider),
        mode,
        commitSha: repo.headSha,
        worktreeDirty,
        guardLogId,
        timeoutMs,
        streamed: template.streamJson,
        elapsedMs: 0,
        filesRead: 0,
        toolCalls: 0,
        recentActions: [],
        stale: mode === 'update' ? values.stale : null,
        affectedFlows: mode === 'update' ? facts.affectedFlows : [],
        omittedEntryPoints: facts.computed.omittedEntryPoints,
      });
      const context = {
        repoId: repo.repoId,
        repoPath: repo.path,
        commitSha: repo.headSha,
        mode,
        provider,
        worktreeDirty,
        guardLogId,
        excluded,
        previousMapId: facts.update?.id ?? null,
        stale: entry.stale,
        affectedFlows: entry.affectedFlows,
      };

      entry.handle = startCodemapRun({
        ...runOptions,
        template,
        prompt: messagesToPrompt(messages),
        repoRoot: repo.path,
        timeoutMs,
        keyStore,
        onProgress: (s) => {
          if (entry.state !== 'running') return;
          Object.assign(entry, { filesRead: s.filesRead, toolCalls: s.toolCalls, recentActions: s.recentActions });
          if (s.model) entry.model = s.model;
          send('progress', entry);
        },
      });
      send('started', entry);
      const settled = entry.handle.done
        .then((outcome) => finishRun(entry, outcome, context))
        .catch((err) => {
          entry.state = 'failed';
          entry.error = messageOf(err);
          send('failed', entry);
        })
        .finally(() => pending.delete(settled));
      pending.add(settled);
      return { ok: true, runId: entry.runId, provider, mode, startedAt: entry.startedAt, guardLogId };
    },

    /** CODEMAP_CANCEL → { ok: true } | { ok: false, code: 'not_running' }: kills the open repo's run. */
    cancel() {
      const repo = currentRepo();
      const entry = repo ? runs.get(repo.repoId) : null;
      if (!entry?.handle || entry.state !== 'running') return fail('not_running', 'No code map run is going for this repository.');
      entry.handle.cancel();
      return { ok: true };
    },

    /** CODEMAP_STATUS → { ok: true, running, run }: the open repo's current or last run (null when none). */
    status() {
      const repo = currentRepo();
      const entry = repo ? runs.get(repo.repoId) : null;
      if (!entry || entry.state === 'starting') return { ok: true, running: Boolean(entry), run: null };
      return { ok: true, running: ACTIVE.has(entry.state), run: view(entry) };
    },

    /**
     * CODEMAP_LATEST → { ok: true, map, failed }: the latest ok map (null when none) and the latest failed
     * run when it is newer (else null) | { ok: false, code ('no_repo'|'read_failed'), message }.
     */
    latest() {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'No repository is open.');
      try {
        const res = readDb((db) => getLatestCodeMaps(db));
        return { ok: true, map: res?.map ?? null, failed: res?.failed ?? null };
      } catch (err) {
        return fail('read_failed', `The code map could not be read: ${messageOf(err)}`);
      }
    },

    /**
     * CODEMAP_STALE → { ok: true, hasMap, mapId, mapCommit, currentCommit, isStale, stale: { changed, added,
     * removed } | null }: the latest map's lock against the analysed commit's module fingerprints
     * | { ok: false, code ('no_repo'|'read_failed'), message }.
     */
    stale() {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'No repository is open.');
      const excluded = excludedFor(repo);
      try {
        const res = readDb((db) => {
          const latest = latestCodeMap(db);
          if (!latest?.lock?.fingerprints) return { hasMap: Boolean(latest), mapId: latest?.id ?? null, mapCommit: latest?.commitSha ?? null, stale: null };
          const stale = staleModules(latest.lock, computeFingerprints(db, repo.headSha, { scope: latest.lock.scope ?? '', excluded }));
          return { hasMap: true, mapId: latest.id, mapCommit: latest.lock.commit ?? latest.commitSha, stale };
        });
        const base = res ?? { hasMap: false, mapId: null, mapCommit: null, stale: null };
        const s = base.stale;
        const isStale = Boolean(s && (s.changed.length > 0 || s.added.length > 0 || s.removed.length > 0));
        return { ok: true, ...base, currentCommit: repo.headSha, isStale };
      } catch (err) {
        return fail('read_failed', `The code map could not be read: ${messageOf(err)}`);
      }
    },

    /** Resolves once no run is going (tests, shutdown). */
    async whenIdle() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },

    /** Cancels every run (app quit). */
    dispose() {
      for (const entry of runs.values()) if (entry.state === 'running') entry.handle?.cancel();
    },
  };
}
