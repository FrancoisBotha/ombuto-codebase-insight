// Handlers behind the Share Report's AI narrative channels (epic 22 SHARE-006,
// FR-154): report:narrative:get, report:narrative:generate,
// report:narrative:cancel and the report:narrative:event stream. Pure of
// Electron, like ./helpAskIpc.js: main injects the open repo, a writable
// insight.db opener, the report model builder (reportHandlers.model), the
// provider resolver (aiHandlers.resolveProvider), the provider status
// (aiHandlers.providerStatus) and the guard decision broker, so unit tests
// drive the handlers with stubs. See src/shared/ipcChannels.js for the payloads.
//
// - The narrative is stored per commit and section set (./reportNarrativeStore.js):
//   the selected sections and the include-names option. forModel() gives the
//   report model its narrative section (ready with the stored text, or not
//   generated, or unavailable with the reason when no provider is set up), so
//   the preview and every export reuse the stored text without a new request.
// - generate(sender, { sections?, includeNames?, regenerate? }) returns a stored
//   narrative at once ({ ok: true, reused: true, narrative }) unless regenerate
//   is true. Otherwise, with no provider set up it resolves
//   { ok: false, code: 'no-provider' }; else { ok: true, requestId, sectionsKey }
//   and the run (./reportNarrativeGraph.js) follows after the reply has gone
//   out. Its events go to the requesting window only, on REPORT_NARRATIVE_EVENT,
//   tagged with requestId and sectionsKey: node steps, tokens, retry, and
//   finally done | cancelled | error. A done run has replaced the stored row.
// - One run at a time. cancel(sender, requestId) aborts it (only the window
//   that started it can); nothing is stored for a cancelled run. A closed
//   window cancels its run.
// - The provider is resolved per run with request kind 'summary': the local
//   provider, or the guarded wrapper bound to the run's insight.db, so the
//   request goes through the outbound guard and guard_log; guard confirmations
//   go to the requesting window.
// - ai_report_narrative and guard_log are read here, inside src/main/ai/ (NFR-018).
import crypto from 'node:crypto';
import { IPC } from '../../shared/ipcChannels.js';
import { validateReportSettingsPatch } from '../report/reportSettingsStore.js';
import { runNarrative as defaultRunNarrative, NARRATIVE_REQUEST_KIND, NO_PROVIDER_MESSAGE } from './reportNarrativeGraph.js';
import { getNarrative, narrativeSectionsKey } from './reportNarrativeStore.js';

/** Why the narrative can't be generated: no AI provider set up. */
export const NARRATIVE_NO_PROVIDER = NO_PROVIDER_MESSAGE;
/** A narrative not generated yet for this section set. */
export const NARRATIVE_NOT_GENERATED = 'The AI narrative is not generated yet.';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const messageOf = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

function redact(text, hidden) {
  let out = String(text ?? '');
  for (const p of hidden) {
    if (typeof p !== 'string' || p === '') continue;
    for (const form of new Set([p, p.replace(/\\/g, '/')])) out = out.split(form).join('<repo>');
  }
  return out;
}

/** Validates the options → { ok: true, settings: { sections?, includeNames? }, regenerate } or a failure. */
function checkOptions(options) {
  if (options === undefined || options === null) return { ok: true, settings: {}, regenerate: false };
  if (!isPlainObject(options)) return fail('bad_request', 'The narrative options must be an object { sections?, includeNames?, regenerate? }.');
  try {
    validateReportSettingsPatch(options);
  } catch (err) {
    return fail('bad_request', messageOf(err));
  }
  if (options.regenerate !== undefined && typeof options.regenerate !== 'boolean') return fail('bad_request', 'regenerate must be true or false.');
  const settings = {};
  if (options.sections !== undefined) settings.sections = [...options.sections];
  if (options.includeNames !== undefined) settings.includeNames = options.includeNames;
  return { ok: true, settings, regenerate: options.regenerate === true };
}

const publicNarrative = (n, guarded = Number.isInteger(n?.guardLogId)) =>
  n
    ? { text: n.text, provider: n.provider, model: n.model, createdAt: n.createdAt, guardLogId: n.guardLogId ?? null, guarded, commitSha: n.commitSha, sectionsKey: n.sectionsKey }
    : null;

/**
 * @param {object} deps
 * @param {() => ({repoId: string, path: string, headSha: string} | null)} deps.currentRepo
 * @param {(repo: object) => import('better-sqlite3').Database} deps.openDb  a writable insight.db; closed after each call
 * @param {(options: {sections?: string[], includeNames?: boolean}) => object} deps.buildModel  the report model (reportHandlers.model)
 * @param {(opts: {db: object, requestKind: string, confirm?: Function}) =>
 *         ({ok: true, provider: object} | {ok: false, code: string, message: string})} deps.resolveProvider
 * @param {() => ({ok: true, remote?: boolean} | {ok: false, code: string, message: string})} [deps.providerStatus]
 *        whether an AI provider is set up, without making a request; without it, none is
 * @param {(request: object, context: {requestId: string, sender: object}) => Promise<string>} [deps.confirmSend]
 * @param {typeof defaultRunNarrative} [deps.runNarrative]
 * @param {() => string} [deps.newRequestId]
 * @param {(fn: () => void) => void} [deps.defer]  runs the generation after the start reply has gone out
 * @param {() => number} [deps.now]  clock, unix seconds
 */
export function createReportNarrativeHandlers({
  currentRepo,
  openDb,
  buildModel,
  resolveProvider,
  providerStatus = null,
  confirmSend = null,
  runNarrative = defaultRunNarrative,
  newRequestId = () => `narrative-${crypto.randomUUID()}`,
  defer = (fn) => setImmediate(fn),
  now,
} = {}) {
  if (typeof currentRepo !== 'function') throw new TypeError('createReportNarrativeHandlers needs currentRepo()');
  if (typeof openDb !== 'function') throw new TypeError('createReportNarrativeHandlers needs openDb(repo)');
  if (typeof buildModel !== 'function') throw new TypeError('createReportNarrativeHandlers needs buildModel(options)');
  if (typeof resolveProvider !== 'function') throw new TypeError('createReportNarrativeHandlers needs resolveProvider(opts)');

  /** requestId → { senderId, sender, controller, ended, detached, commitSha, sectionsKey } */
  const runs = new Map();
  const watched = new Set();

  const canSend = (sender) => sender && !(typeof sender.isDestroyed === 'function' && sender.isDestroyed());
  const send = (sender, payload) => {
    if (!canSend(sender)) return;
    try {
      sender.send(IPC.REPORT_NARRATIVE_EVENT, payload);
    } catch {
      // The window went away between the check and the send.
    }
  };

  function watch(sender) {
    if (!sender || watched.has(sender.id)) return;
    watched.add(sender.id);
    sender.once?.('destroyed', () => {
      watched.delete(sender.id);
      for (const entry of runs.values()) {
        if (entry.senderId !== sender.id) continue;
        entry.detached = true;
        entry.controller.abort();
      }
    });
  }

  function providerReady() {
    if (typeof providerStatus !== 'function') return fail('no-provider', NARRATIVE_NO_PROVIDER);
    try {
      const status = providerStatus();
      if (status?.ok) return { ok: true };
      return fail('no-provider', NARRATIVE_NO_PROVIDER, { providerCode: status?.code ?? null, detail: status?.message ?? null });
    } catch (err) {
      return fail('no-provider', NARRATIVE_NO_PROVIDER, { detail: messageOf(err) });
    }
  }

  const runningFor = (commitSha, sectionsKey) => {
    for (const [requestId, entry] of runs) if (entry.commitSha === commitSha && entry.sectionsKey === sectionsKey) return requestId;
    return null;
  };

  const closeDb = (db) => {
    try {
      if (db?.open !== false) db?.close?.();
    } catch {
      // already closed
    }
  };

  /**
   * The narrative's state for a commit and section choice, read from `db`:
   * { state: 'ready'|'generating'|'not-generated'|'unavailable', code, reason, narrative, sectionsKey, requestId }.
   */
  function stateFor(db, commitSha, { sections = [], includeNames = false } = {}) {
    const sectionsKey = narrativeSectionsKey(sections, includeNames);
    let stored = null;
    try {
      stored = db && commitSha ? getNarrative(db, commitSha, sectionsKey) : null;
    } catch {
      stored = null;
    }
    const base = { sectionsKey, requestId: runningFor(commitSha, sectionsKey) };
    if (stored) return { ...base, state: 'ready', code: null, reason: null, narrative: publicNarrative(stored) };
    if (base.requestId) return { ...base, state: 'generating', code: null, reason: NARRATIVE_NOT_GENERATED, narrative: null };
    const ready = providerReady();
    if (!ready.ok) return { ...base, state: 'unavailable', code: ready.code, reason: ready.message, narrative: null };
    return { ...base, state: 'not-generated', code: 'not-generated', reason: NARRATIVE_NOT_GENERATED, narrative: null };
  }

  async function runOne(requestId, entry, repo, model) {
    const hidden = repo?.path ? [repo.path] : [];
    const emit = (event) => {
      if (entry.detached || entry.ended) return;
      if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') entry.ended = true;
      const payload =
        event.type === 'error'
          ? { ...event, error: { ...event.error, message: redact(event.error?.message ?? 'The AI narrative could not be written.', hidden) } }
          : event;
      send(entry.sender, { requestId, sectionsKey: entry.sectionsKey, ...payload });
    };

    let db = null;
    try {
      try {
        db = openDb(repo);
      } catch {
        emit({ type: 'error', error: { code: 'no_database', message: 'This repository has no analysis data yet. Wait for the analysis to finish, then try again.' } });
        return;
      }
      const resolved = resolveProvider({
        db,
        requestKind: NARRATIVE_REQUEST_KIND,
        ...(typeof confirmSend === 'function' ? { confirm: (req) => confirmSend(req, { requestId, sender: entry.sender }) } : {}),
      });
      if (!resolved?.ok || !resolved.provider) {
        emit({ type: 'error', error: { code: 'no-provider', message: resolved?.message ?? NARRATIVE_NO_PROVIDER } });
        return;
      }
      const provider = resolved.provider;
      if (entry.controller.signal.aborted) {
        emit({ type: 'cancelled' });
        return;
      }
      const outcome = await runNarrative({
        db,
        model,
        getProvider: () => provider,
        signal: entry.controller.signal,
        ...(typeof now === 'function' ? { now } : {}),
        onEvent: (event) => {
          if (event.type === 'node' || event.type === 'token' || event.type === 'retry') emit(event);
        },
      });
      if (outcome?.status === 'done') {
        emit({ type: 'done', narrative: publicNarrative(outcome.narrative, outcome.narrative?.guarded === true), attempts: outcome.attempts });
      } else if (outcome?.status === 'error') {
        emit({ type: 'error', error: outcome.error ?? { code: 'narrative_failed', message: 'The AI narrative could not be written.' } });
      } else {
        emit({ type: 'cancelled' });
      }
    } catch (err) {
      emit({ type: 'error', error: { code: err?.code ?? 'narrative_failed', message: messageOf(err) } });
    } finally {
      runs.delete(requestId);
      closeDb(db);
    }
  }

  return {
    /**
     * The report model's narrative input for the open repo (reportHandlers' narrative
     * dependency): read on the model's own (readonly) connection.
     */
    forModel(db, repo, settings) {
      return stateFor(db, repo?.headSha ?? null, settings);
    },

    /**
     * REPORT_NARRATIVE_GET ({ sections?, includeNames? }) → { ok: true, commitSha, sectionsKey, state, code,
     * reason, narrative, requestId } or a failure. Never makes an AI request.
     */
    get(options) {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'Analyse a repository first.');
      const checked = checkOptions(options);
      if (!checked.ok) return checked;
      let db = null;
      try {
        const model = buildModel(checked.settings);
        if (!model?.available) return { ok: true, commitSha: repo.headSha, sectionsKey: null, state: 'unavailable', code: 'no_report', reason: model?.reason ?? 'Analyse a repository first.', narrative: null, requestId: null };
        try {
          db = openDb(repo);
        } catch {
          db = null;
        }
        return { ok: true, commitSha: model.commitSha, ...stateFor(db, model.commitSha, model.options) };
      } catch (err) {
        return fail('narrative_failed', redact(messageOf(err), [repo.path]));
      } finally {
        closeDb(db);
      }
    },

    /**
     * REPORT_NARRATIVE_GENERATE ({ sections?, includeNames?, regenerate? }) →
     * { ok: true, reused: true, sectionsKey, narrative } (stored, no request) |
     * { ok: true, requestId, sectionsKey } (events follow on REPORT_NARRATIVE_EVENT, to this window only) |
     * { ok: false, code: 'bad_request'|'no_repo'|'no_report'|'no-provider'|'busy', message }.
     */
    generate(sender, options) {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'Analyse a repository first.');
      const checked = checkOptions(options);
      if (!checked.ok) return checked;
      let model;
      try {
        model = buildModel(checked.settings);
      } catch (err) {
        return fail('no_report', redact(messageOf(err), [repo.path]));
      }
      if (!model?.available) return fail('no_report', model?.reason ?? 'Analyse a repository first.');
      const sectionsKey = narrativeSectionsKey(model.options.sections, model.options.includeNames);

      if (!checked.regenerate) {
        let db = null;
        try {
          db = openDb(repo);
          const stored = getNarrative(db, model.commitSha, sectionsKey);
          if (stored) return { ok: true, reused: true, sectionsKey, narrative: publicNarrative(stored) };
        } catch {
          // No database or table yet: generate.
        } finally {
          closeDb(db);
        }
      }

      const ready = providerReady();
      if (!ready.ok) return ready;
      if (runs.size > 0) return fail('busy', 'An AI narrative is already being written. Cancel it or wait for it to finish.');

      watch(sender);
      const requestId = newRequestId();
      const entry = { senderId: sender?.id, sender, controller: new AbortController(), ended: false, detached: false, commitSha: model.commitSha, sectionsKey };
      runs.set(requestId, entry);
      defer(() => runOne(requestId, entry, repo, model));
      return { ok: true, requestId, sectionsKey };
    },

    /** REPORT_NARRATIVE_CANCEL (requestId) → boolean; only the window that started the run can stop it. */
    cancel(sender, requestId) {
      const entry = typeof requestId === 'string' ? runs.get(requestId) : undefined;
      if (!entry || entry.senderId !== sender?.id) return false;
      entry.controller.abort();
      return true;
    },

    /** Running generations (tests, diagnostics). */
    activeCount: () => runs.size,

    /** App quit: cancels every running generation. */
    dispose() {
      for (const entry of runs.values()) entry.controller.abort();
    },
  };
}
