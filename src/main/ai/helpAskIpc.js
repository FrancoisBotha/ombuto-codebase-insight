// Handlers behind the help chatbot channels (epic 21 HELP-008: FR-146,
// FR-147): help:ask, help:cancel and the help event stream. Pure of Electron,
// like ./aiDiagramIpc.js: main injects the open repo, a writable insight.db
// opener (for guard_log), the provider resolver (aiHandlers.resolveProvider),
// the provider status (aiHandlers.providerStatus), the screen context builder
// (HELP-007's help:context handler) and the guard decision broker, so unit
// tests drive the handlers with stubs. See src/shared/ipcChannels.js for the
// payloads.
//
// - ask(sender, { screen, question, descriptor? }) validates the request, then:
//   no provider set up → { ok: false, code: 'no-provider' } (the chat tab links
//   to LLM settings; the About tab works without one); a question about the
//   code (./helpCodeQuestion.js, a fixed rule, not the model) → { ok: true,
//   handoff: { target: 'ask', question, message } } and nothing is sent; else
//   { ok: true, requestId, screen } at once. The run (./helpGraph.js) follows
//   after the reply has gone out; its events go to the requesting window only,
//   on HELP_EVENT, tagged with requestId and screen: node steps, tokens, retry,
//   and finally done | cancelled | error.
// - One run at a time. cancel(sender, requestId) aborts it (only the window
//   that started it can); the signal reaches the provider, so generation stops
//   within a second. A closed window cancels its run.
// - The provider is resolved per run with request kind 'help'. A remote one is
//   the guarded wrapper bound to the open repo's insight.db, so the request (the
//   screen context included) goes through the outbound guard and is written to
//   guard_log; guard confirmations go to the requesting window. A local
//   provider needs no database and nothing is logged.
// - History is kept per repo and screen in this object's memory for the
//   session only: nothing is written to any table (no ai_* storage).
import crypto from 'node:crypto';
import { IPC } from '../../shared/ipcChannels.js';
import { SCREEN_IDS } from '../../shared/help/glossary.js';
import { runHelp as defaultRunHelp, HELP_REQUEST_KIND, HELP_QUESTION_MAX } from './helpGraph.js';
import { isCodeQuestion, handoffFor } from './helpCodeQuestion.js';

/** Earlier turns on a screen sent with each new question. */
export const HELP_HISTORY_TURNS = 4;

/** Turns kept per screen for the session. */
export const HELP_HISTORY_MAX = 20;

export const HELP_NO_PROVIDER = 'No AI provider is set up. Choose one in Settings → LLM Provider to ask about this screen.';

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

/** Validates a help:ask request → { ok: true, screen, question, descriptor } or a failure. */
function checkRequest(request) {
  if (!isPlainObject(request)) return fail('bad_request', 'A help question must be an object { screen, question, descriptor? }.');
  const { screen, question, descriptor } = request;
  if (!SCREEN_IDS.includes(screen)) return fail('bad_request', `The screen must be one of ${SCREEN_IDS.join(', ')}.`);
  if (typeof question !== 'string' || question.trim() === '') return fail('bad_request', 'Type a question first.');
  if (question.length > HELP_QUESTION_MAX) return fail('bad_request', `A help question is at most ${HELP_QUESTION_MAX} characters.`);
  if (descriptor !== undefined && descriptor !== null && !isPlainObject(descriptor)) return fail('bad_request', 'The screen descriptor must be an object.');
  return { ok: true, screen, question: question.trim(), descriptor: { ...(descriptor ?? {}), screen } };
}

/**
 * @param {object} deps
 * @param {() => ({repoId: string, path: string, headSha: string} | null)} deps.currentRepo
 * @param {(repo: object) => import('better-sqlite3').Database} deps.openDb  a writable insight.db (for guard_log); closed after each run
 * @param {(opts: {db: object|null, requestKind: string, confirm?: Function}) =>
 *         ({ok: true, provider: object} | {ok: false, code: string, message: string})} deps.resolveProvider
 * @param {() => ({ok: true, remote: boolean} | {ok: false, code: string, message: string})} [deps.providerStatus]
 *        whether an AI provider is set up, without making a request (aiHandlers.providerStatus); without it, none is
 * @param {(descriptor: object) => ({text: string}|Promise<{text: string}>)} [deps.screenContext]  HELP-007's builder
 * @param {(request: object, context: {requestId: string, sender: object}) => Promise<string>} [deps.confirmSend]
 * @param {typeof defaultRunHelp} [deps.runHelp]
 * @param {(fileName: string) => string|null} [deps.readHelp]
 * @param {() => string} [deps.newRequestId]
 * @param {(fn: () => void) => void} [deps.defer]  runs the generation after the start reply has gone out
 */
export function createHelpAskHandlers({
  currentRepo,
  openDb,
  resolveProvider,
  providerStatus = null,
  screenContext = null,
  confirmSend = null,
  runHelp = defaultRunHelp,
  readHelp,
  newRequestId = () => `help-${crypto.randomUUID()}`,
  defer = (fn) => setImmediate(fn),
} = {}) {
  if (typeof currentRepo !== 'function') throw new TypeError('createHelpAskHandlers needs currentRepo()');
  if (typeof openDb !== 'function') throw new TypeError('createHelpAskHandlers needs openDb(repo)');
  if (typeof resolveProvider !== 'function') throw new TypeError('createHelpAskHandlers needs resolveProvider(opts)');

  /** requestId → { senderId, sender, controller, ended, detached } */
  const runs = new Map();
  const watched = new Set();
  /** `${repoId}|${screen}` → [{ question, answer, sources }], this session only */
  const histories = new Map();

  const historyKey = (screen, repo = currentRepo()) => `${repo?.repoId ?? ''}|${screen}`;

  const canSend = (sender) => sender && !(typeof sender.isDestroyed === 'function' && sender.isDestroyed());
  const send = (sender, payload) => {
    if (!canSend(sender)) return;
    try {
      sender.send(IPC.HELP_EVENT, payload);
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

  /** { ok: true, remote } when a provider is set up, else the no-provider failure. */
  function providerReady() {
    if (typeof providerStatus !== 'function') return fail('no-provider', HELP_NO_PROVIDER);
    try {
      const status = providerStatus();
      if (status?.ok) return { ok: true, remote: status.remote === true };
      return fail('no-provider', HELP_NO_PROVIDER, { providerCode: status?.code ?? null, detail: status?.message ?? null });
    } catch (err) {
      return fail('no-provider', HELP_NO_PROVIDER, { detail: messageOf(err) });
    }
  }

  function remember(key, turn) {
    const list = histories.get(key) ?? [];
    list.push(turn);
    while (list.length > HELP_HISTORY_MAX) list.shift();
    histories.set(key, list);
  }

  async function runOne(requestId, entry, repo, request, remote) {
    const hidden = repo?.path ? [repo.path] : [];
    const emit = (event) => {
      if (entry.detached || entry.ended) return;
      if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') entry.ended = true;
      const payload =
        event.type === 'error'
          ? { ...event, error: { ...event.error, message: redact(event.error?.message ?? 'The help question could not be answered.', hidden) } }
          : event;
      send(entry.sender, { requestId, screen: request.screen, ...payload });
    };

    const key = historyKey(request.screen, repo);
    let db = null;
    try {
      if (remote) {
        try {
          db = openDb(repo);
        } catch {
          emit({ type: 'error', error: { code: 'no_database', message: 'This repository has no analysis data yet. Wait for the analysis to finish, then try again.' } });
          return;
        }
      }
      const resolved = resolveProvider({
        db,
        requestKind: HELP_REQUEST_KIND,
        ...(typeof confirmSend === 'function' ? { confirm: (req) => confirmSend(req, { requestId, sender: entry.sender }) } : {}),
      });
      if (!resolved?.ok || !resolved.provider) {
        emit({ type: 'error', error: { code: 'no-provider', message: resolved?.message ?? HELP_NO_PROVIDER } });
        return;
      }
      const provider = resolved.provider;
      if (entry.controller.signal.aborted) {
        emit({ type: 'cancelled' });
        return;
      }
      const history = (histories.get(key) ?? []).slice(-HELP_HISTORY_TURNS).map(({ question, answer }) => ({ question, answer }));
      const outcome = await runHelp({
        screen: request.screen,
        question: request.question,
        descriptor: request.descriptor,
        history,
        getProvider: () => provider,
        ...(typeof screenContext === 'function' ? { getScreenContext: screenContext } : {}),
        ...(typeof readHelp === 'function' ? { readHelp } : {}),
        signal: entry.controller.signal,
        onEvent: (event) => {
          if (event.type === 'node' || event.type === 'token' || event.type === 'retry') emit(event);
        },
      });
      if (outcome?.status === 'done' && !entry.controller.signal.aborted) {
        remember(key, { question: request.question, answer: outcome.answer, sources: [...outcome.sources] });
        emit({ type: 'done', result: outcome });
      } else if (outcome?.status === 'error') {
        emit({ type: 'error', error: outcome.error ?? { code: 'help_failed', message: 'The help question could not be answered.' } });
      } else {
        emit({ type: 'cancelled' });
      }
    } catch (err) {
      emit({ type: 'error', error: { code: err?.code ?? 'help_failed', message: messageOf(err) } });
    } finally {
      runs.delete(requestId);
      try {
        if (db?.open !== false) db?.close?.();
      } catch {
        // already closed
      }
    }
  }

  return {
    /**
     * HELP_ASK ({ screen, question, descriptor? }) → { ok: true, requestId, screen } |
     * { ok: true, handoff: { target: 'ask', question, message } } |
     * { ok: false, code: 'bad_request'|'no-provider'|'no_repo'|'busy', message }.
     * Events follow on HELP_EVENT, to this window only.
     */
    ask(sender, request) {
      const checked = checkRequest(request);
      if (!checked.ok) return checked;
      const ready = providerReady();
      if (!ready.ok) return ready;
      if (isCodeQuestion(checked.question)) return { ok: true, handoff: handoffFor(checked.question) };
      const repo = currentRepo();
      // A remote request is logged in the repo's guard_log; with no repo open there is nowhere to log it.
      if (ready.remote && !repo) return fail('no_repo', 'Open a repository to ask a remote provider: its requests are logged in that repository (Settings → What was sent).');
      if (runs.size > 0) return fail('busy', 'A help question is already being answered. Cancel it or wait for it to finish.');

      watch(sender);
      const requestId = newRequestId();
      const entry = { senderId: sender?.id, sender, controller: new AbortController(), ended: false, detached: false };
      runs.set(requestId, entry);
      defer(() => runOne(requestId, entry, repo, checked, ready.remote));
      return { ok: true, requestId, screen: checked.screen };
    },

    /** HELP_CANCEL (requestId) → boolean; only the window that started the run can stop it. */
    cancel(sender, requestId) {
      const entry = typeof requestId === 'string' ? runs.get(requestId) : undefined;
      if (!entry || entry.senderId !== sender?.id) return false;
      entry.controller.abort();
      return true;
    },

    /** This session's turns on `screen` for the open repo, oldest first (copies). */
    history(screen) {
      return (histories.get(historyKey(screen)) ?? []).map((t) => ({ ...t, sources: [...t.sources] }));
    },

    /** Running help questions (tests, diagnostics). */
    activeCount: () => runs.size,

    /** App quit: cancels every running question; the session's history goes with the process. */
    dispose() {
      for (const entry of runs.values()) entry.controller.abort();
      histories.clear();
    },
  };
}
